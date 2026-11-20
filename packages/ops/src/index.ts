import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { join, resolve } from 'node:path';
import { InboxFeed, type ConversationEvent } from '@teno/conversations';
import { Activity } from '@teno/core';
import { Config, Context, Effect, Layer, Option, Redacted, Schedule, Stream } from 'effect';
import { openDb, type OpsDb } from './db.ts';
import { fingerprint, listFiles, readFileUnder } from './files.ts';
import { makeProjector, type OpsEvent } from './project.ts';
import type { RuntimeRow } from './rows.ts';

export * from './rows.ts';
export { makeProjector, type Batch, type OpsEvent, type Projector } from './project.ts';
export { batchStatements, insertStatement, openDb, type OpsDb } from './db.ts';
export { schemaSql } from './schema.ts';
export { listFiles, readFileUnder, type FileContent, type FileInfo } from './files.ts';

/** Where operations events go. Without a database, nowhere. */
export class OpsStore extends Context.Service<
  OpsStore,
  {
    readonly home: string;
    /** False when OPS_DATABASE_URL is not set: nothing is recorded. */
    readonly recording: boolean;
    readonly publish: (event: OpsEvent) => void;
  }
>()('@teno/ops/OpsStore') {}

const settings = Config.all({
  database: Config.Redacted('OPS_DATABASE_URL').pipe(Config.option),
  retentionDays: Config.Int('OPS_RETENTION_DAYS').pipe(Config.withDefault(14)),
  flushMs: Config.Int('OPS_FLUSH_MS').pipe(Config.withDefault(150)),
  agent: Config.String('AGENT_NAME').pipe(Config.withDefault('Teno')),
  release: Config.String('RELEASE').pipe(Config.withDefault('local')),
  llmKey: Config.Redacted('LLM_API_KEY').pipe(
    Config.orElse(() => Config.Redacted('FIREWORKS_API_KEY')),
    Config.option,
  ),
  model: Config.String('LLM_MODEL').pipe(
    Config.withDefault('accounts/fireworks/models/deepseek-v4p1-flash'),
  ),
  classifierKey: Config.Redacted('TYPESAFE_API_KEY').pipe(Config.option),
  classifierModel: Config.String('CLASSIFIER_MODEL').pipe(Config.withDefault('jev-latest')),
  sttUrl: Config.String('STT_URL').pipe(Config.withDefault('http://stt:5092/v1')),
  ttsUrl: Config.String('TTS_URL').pipe(Config.withDefault('http://tts:8000/v1')),
  home: Config.String('TENO_HOME').pipe(Config.withDefault('.teno')),
});

/** Conversations on disk that the database has never seen, replayed as if they just happened. */
const importHistory = async (
  home: string,
  db: OpsDb,
  /** Conversations this process has already received events for: they are live, not history. */
  seen: ReadonlySet<string>,
  publish: (event: OpsEvent) => void,
) => {
  const dir = join(home, 'conversations');
  const names = (await readdir(dir).catch(() => [])).filter((n) => n.endsWith('.jsonl'));
  const known = await db.knownSessions();
  let imported = 0;
  for (const name of names) {
    const id = name.slice(0, -'.jsonl'.length);
    if (known.has(id) || seen.has(id)) continue;
    const text = await readFile(join(dir, name), 'utf8').catch(() => '');
    const events: ConversationEvent[] = [];
    for (const row of text.split('\n')) {
      if (!row) continue;
      try {
        events.push(JSON.parse(row) as ConversationEvent);
      } catch {
        // A half-written last line.
      }
    }
    const last = events.at(-1);
    if (!last) continue;
    for (const event of events) publish({ type: 'feed', conversationId: id, event });
    if (last.type !== 'session_ended') {
      publish({
        type: 'feed',
        conversationId: id,
        event: { type: 'session_ended', t: last.t, reason: 'unknown' },
      });
    }
    imported++;
  }
  return imported;
};

const store = Layer.effect(
  OpsStore,
  Effect.gen(function* () {
    const c = yield* settings;
    const home = resolve(c.home);
    if (Option.isNone(c.database)) {
      yield* Effect.logInfo('OPS_DATABASE_URL is not set: operations are not recorded');
      return OpsStore.of({ home, recording: false, publish: () => {} });
    }
    const url = Redacted.value(c.database.value);
    const db = yield* Effect.acquireRelease(
      Effect.sync(() => openDb(url)),
      (db) => Effect.promise(() => db.close().catch(() => {})),
    );
    const agents = Option.isSome(c.llmKey);
    const now = Date.now();
    const runtime: RuntimeRow = {
      id: 'runtime',
      agent: c.agent,
      release: c.release,
      model: agents ? c.model : null,
      classifier: !agents
        ? 'off'
        : Option.isSome(c.classifierKey)
          ? c.classifierModel
          : 'heuristics',
      sttUrl: c.sttUrl,
      ttsUrl: c.ttsUrl,
      home,
      node: process.version,
      pid: process.pid,
      startedAt: now,
      heartbeatAt: now,
      fsVersion: 0,
      counters: {},
    };

    // Events are folded from the first moment; rows reach the database once it answers. The
    // runtime never waits for it, and a database that is down costs history, not the call.
    let projector = makeProjector({ boot: now.toString(36), runtime });
    const seen = new Set<string>();
    const write = Effect.gen(function* () {
      const batch = projector.take();
      if (!batch) return;
      yield* Effect.tryPromise(() => db.write(batch)).pipe(
        Effect.retry({ times: 4, schedule: Schedule.exponential('500 millis') }),
        Effect.catch((e) => Effect.logWarning('ops write dropped', String(e.cause))),
      );
    });

    yield* Effect.forkScoped(
      Effect.gen(function* () {
        yield* Effect.tryPromise(() => db.prepare()).pipe(
          Effect.tapError((e) => Effect.logInfo('waiting for the ops database', String(e.cause))),
          Effect.retry({ schedule: Schedule.spaced('2 seconds') }),
        );
        // Totals from earlier runs. Whatever was folded while waiting is written first.
        const carried = yield* Effect.promise(() => db.agents().catch(() => []));
        if (carried.length) {
          const early = projector.take();
          projector = makeProjector({ boot: now.toString(36), runtime, agents: carried });
          if (early) yield* Effect.promise(() => db.write(early).catch(() => {}));
        }
        yield* Effect.logInfo('ops database ready');
        const imported = yield* Effect.promise(() =>
          importHistory(home, db, seen, (event) => projector.apply(event)).catch(() => 0),
        );
        if (imported) yield* Effect.logInfo('imported conversations from disk', { imported });
        yield* Effect.forkScoped(
          Effect.promise(() => db.prune(c.retentionDays, Date.now()).catch(() => {})).pipe(
            Effect.andThen(Effect.sleep('1 hour')),
            Effect.forever,
          ),
        );
        yield* write.pipe(Effect.andThen(Effect.sleep(`${c.flushMs} millis`)), Effect.forever);
      }),
    );
    yield* Effect.addFinalizer(() => write);

    return OpsStore.of({
      home,
      recording: true,
      publish: (event) => {
        if (event.type === 'feed') seen.add(event.conversationId);
        projector.apply(event);
      },
    });
  }),
);

const json = (res: ServerResponse, status: number, body: unknown) =>
  void res
    .writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    .end(JSON.stringify(body));

export type OpsOptions = {
  /** Extra counters to show (a host's packet and stream counts, for example). */
  readonly counters?: () => Readonly<Record<string, number>>;
};

/**
 * The runtime's side of operations: it forwards the inbox feed, samples the process, and
 * serves the workspace files on OPS_PORT (off when unset). Live data does not come from here;
 * the console syncs it from the database. The file API has no authentication: keep it on a
 * private network, behind the console or your own proxy.
 *
 *   GET /api/files           every file under TENO_HOME
 *   GET /api/file?path=      one file's contents
 */
const server = (options: OpsOptions) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const port = yield* Config.Int('OPS_PORT').pipe(Config.option);
      const ops = yield* OpsStore;
      const feed = yield* InboxFeed;

      if (ops.recording) {
        yield* Effect.forkScoped(
          Stream.fromPubSub(feed).pipe(
            Stream.runForEach(({ conversationId, event }) =>
              Effect.sync(() => ops.publish({ type: 'feed', conversationId, event })),
            ),
          ),
        );

        // Process samples, and a cheap poll for file changes (agents write through a sandbox).
        const lag = monitorEventLoopDelay({ resolution: 20 });
        lag.enable();
        let cpu = process.cpuUsage();
        let cpuAt = performance.now();
        let files = '';
        yield* Effect.forkScoped(
          Effect.gen(function* () {
            const now = performance.now();
            const used = process.cpuUsage(cpu);
            const memory = process.memoryUsage();
            ops.publish({
              type: 'stats',
              t: Date.now(),
              sample: {
                t: Date.now(),
                rss: memory.rss,
                heap: memory.heapUsed,
                cpu: (used.user + used.system) / 1000 / Math.max(1, now - cpuAt),
                lag: lag.percentile(99) / 1e6,
              },
              counters: options.counters?.() ?? {},
            });
            lag.reset();
            cpu = process.cpuUsage();
            cpuAt = now;
            const next = fingerprint(yield* Effect.promise(() => listFiles(ops.home)));
            if (files && next !== files) ops.publish({ type: 'fs', t: Date.now() });
            files = next;
          }).pipe(Effect.delay('2 seconds'), Effect.forever),
        );
        yield* Effect.addFinalizer(() => Effect.sync(() => lag.disable()));
      }

      if (Option.isNone(port)) return;
      const handle = async (req: IncomingMessage, res: ServerResponse) => {
        const url = new URL(req.url ?? '/', 'http://ops');
        if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' });
        if (url.pathname === '/api/files') return json(res, 200, await listFiles(ops.home));
        if (url.pathname === '/api/file') {
          const file = await readFileUnder(ops.home, url.searchParams.get('path') ?? '');
          return file ? json(res, 200, file) : json(res, 404, { error: 'not found' });
        }
        json(res, 404, { error: 'not found' });
      };

      yield* Effect.acquireRelease(
        Effect.callback<ReturnType<typeof createServer>>((resume) => {
          const http = createServer((req, res) => {
            handle(req, res).catch(() => {
              if (!res.headersSent) json(res, 500, { error: 'internal error' });
              else res.end();
            });
          });
          http.listen(port.value, '0.0.0.0', () => resume(Effect.succeed(http)));
        }),
        (http) =>
          Effect.sync(() => {
            http.closeAllConnections();
            http.close();
          }),
      );
      yield* Effect.logInfo('ops api listening', { port: port.value });
    }),
  );

/**
 * Operations as two layers, because it sits on both sides of the runtime:
 *
 *   Ops.activity   provides Activity (what the runtime emits) and the store that records it
 *   Ops.server     feeds the store and serves the workspace files; needs the InboxFeed
 */
export const Ops = {
  activity: Layer.effect(
    Activity,
    Effect.map(OpsStore, (ops) => ({ emit: ops.publish })),
  ).pipe(Layer.provideMerge(store)),
  server,
};
