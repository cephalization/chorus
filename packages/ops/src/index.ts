import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createReadStream, readFileSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { join, resolve } from 'node:path';
import { InboxFeed, type ConversationEvent } from '@chorus/conversations';
import { Activity, ApiRoutes } from '@chorus/core';
import { Config, Context, Effect, Layer, Option, Redacted, Schedule, Stream } from 'effect';
import { openDb, type OpsDb } from './db.ts';
import {
  MAX_UPLOAD_BYTES,
  fingerprint,
  listFiles,
  locateFileUnder,
  readFileUnder,
  removeFileUnder,
  writeFileUnder,
  writtenAt,
} from './files.ts';
import { makeProjector, type OpsEvent } from './project.ts';
import type { RuntimeRow } from './rows.ts';
import { ExecutorStore, executorLayer } from './executor.ts';
import {
  SecretStore,
  credentialReason,
  findCredentials,
  moveCredentials,
  secretsLayer,
  type SecretUser,
} from './secrets.ts';

export * from './rows.ts';
export { makeProjector, type Batch, type OpsEvent, type Projector } from './project.ts';
export { batchStatements, insertStatement, openDb, type OpsDb } from './db.ts';
export { schemaSql } from './schema.ts';
export {
  ExecutorStore,
  executorLayer,
  makeExecutor,
  memoryGrants,
  type ExecutorService,
  type Grant,
} from './executor.ts';
export {
  SecretStore,
  makeSecretStore,
  memoryRows,
  secretsLayer,
  type SecretStoreService,
} from './secrets.ts';
export {
  listFiles,
  readFileUnder,
  removeFileUnder,
  writeFileUnder,
  type FileContent,
  type FileInfo,
} from './files.ts';

/** Where operations events go. Without a database, nowhere. */
export class OpsStore extends Context.Service<
  OpsStore,
  {
    readonly home: string;
    /** False when OPS_DATABASE_URL is not set: nothing is recorded. */
    readonly recording: boolean;
    readonly publish: (event: OpsEvent) => void;
  }
>()('@chorus/ops/OpsStore') {}

const settings = Config.all({
  database: Config.Redacted('OPS_DATABASE_URL').pipe(Config.option),
  retentionDays: Config.Int('OPS_RETENTION_DAYS').pipe(Config.withDefault(14)),
  flushMs: Config.Int('OPS_FLUSH_MS').pipe(Config.withDefault(150)),
  agent: Config.String('AGENT_NAME').pipe(Config.withDefault('Coral')),
  release: Config.String('RELEASE').pipe(Config.withDefault('local')),
  classifierKey: Config.Redacted('TYPESAFE_API_KEY').pipe(Config.option),
  classifierModel: Config.String('CLASSIFIER_MODEL').pipe(Config.withDefault('jev-latest')),
  sttUrl: Config.String('STT_URL').pipe(Config.withDefault('http://stt:5092/v1')),
  ttsUrl: Config.String('TTS_URL').pipe(Config.withDefault('http://tts:8000/v1')),
  home: Config.String('CHORUS_HOME').pipe(Config.withDefault('.chorus')),
});

const parseEvents = (text: string) => {
  const events: ConversationEvent[] = [];
  for (const row of text.split('\n')) {
    if (!row) continue;
    try {
      events.push(JSON.parse(row) as ConversationEvent);
    } catch {
      // A half-written last line.
    }
  }
  return events;
};

const readText = (path: string) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};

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
    const events = parseEvents(await readFile(join(dir, name), 'utf8').catch(() => ''));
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
    const now = Date.now();
    const runtime: RuntimeRow = {
      id: 'runtime',
      agent: c.agent,
      release: c.release,
      // Filled in when the agents start and say which models they run on.
      model: null,
      classifier: Option.isSome(c.classifierKey) ? c.classifierModel : 'heuristics',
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
        if (event.type === 'feed') {
          seen.add(event.conversationId);
          const start = event.event;
          const fresh = start.type === 'session_started' && !start.resumed;
          if (!fresh && !projector.has(event.conversationId)) {
            // Something happened in a session this process no longer holds (it ended, or was
            // held before a restart): its transcript on disk says where it had got to, so that
            // this event changes that row and continues its lines.
            const all = parseEvents(
              readText(join(home, 'conversations', `${event.conversationId}.jsonl`)),
            );
            const at = all.findLastIndex((e) => e.type === start.type && e.t === start.t);
            projector.restore(event.conversationId, at < 0 ? all : all.slice(0, at));
          }
        }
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
 * serves and accepts workspace files on OPS_PORT (off when unset). Live data does not come from here;
 * the console syncs it from the database. This API has no login of its own: keep it on a
 * private network, behind the console or your own proxy.
 *
 *   GET    /api/files         every file under CHORUS_HOME; dependency, cache and build
 *                             directories are listed closed, and ?under= lists one of them
 *   GET    /api/file?path=    one file's contents
 *   GET    /api/file/raw?path=  the file's bytes: pictures, sound and video inline (with Range),
 *                             anything else as a download
 *   PUT    /api/file?path=    write a file (the request body is its contents); one under files/ that
 *                             looks like a credential is refused with 409 unless &anyway=1.
 *                             With &since=<mtime>, the write is refused with 412 when the file
 *                             was written after that: an editor does not overwrite newer work
 *   DELETE /api/file?path=    delete a file
 *   GET    /api/secrets       the secrets by name (never a value), and, for the owner, the
 *                             files under /files that look like credentials
 *   PUT    /api/secrets       { name, value?, shared? }: add one, or change one of your own
 *   DELETE /api/secrets?name= delete one
 *   POST   /api/secrets/move  { path, shared }: the owner moves a file's NAME=value lines
 *                             into the store and the file is deleted
 *   GET    /api/executor      whether there is an Executor, and the asker's connection to it
 *   DELETE /api/executor      end the asker's connection
 *   POST   /api/executor/connect   { base }: where to send the browser to connect
 *   GET    /api/executor/callback  where Executor sends the browser back; redirects to Settings
 *   anything in `ApiRoutes`   routes other features add, such as /api/models
 */
const server = (options: OpsOptions) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const port = yield* Config.Int('OPS_PORT').pipe(Config.option);
      const ops = yield* OpsStore;
      const feed = yield* InboxFeed;
      const routes = Option.getOrUndefined(yield* Effect.serviceOption(ApiRoutes));
      const secrets = Option.getOrUndefined(yield* Effect.serviceOption(SecretStore));
      const executor = Option.getOrUndefined(yield* Effect.serviceOption(ExecutorStore));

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
        const path = url.searchParams.get('path') ?? '';
        const header = (name: string) => {
          const value = req.headers[name];
          return Array.isArray(value) ? value[0] : value;
        };
        const body = async () => {
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of req as AsyncIterable<Buffer>) {
            size += chunk.length;
            if (size > 65_536) throw new Error('body too large');
            chunks.push(chunk);
          }
          return chunks.length
            ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown)
            : {};
        };
        const route = routes?.find(url.pathname);
        if (route) {
          const answer = await route({ method: req.method ?? 'GET', url, header, json: body });
          return json(res, answer.status, answer.body);
        }
        if (url.pathname === '/api/executor' || url.pathname.startsWith('/api/executor/')) {
          // Nothing here is an error when there is no Executor: the console asks to find out.
          if (!executor) return json(res, 200, { enabled: false });
          const who = {
            id: header('x-chorus-user-id') ?? '',
            name: decodeURIComponent(header('x-chorus-user-name') ?? '') || 'Someone',
            owner: header('x-chorus-user-owner') === '1',
          };
          if (!who.id) return json(res, 401, { error: 'sign in first' });
          if (url.pathname === '/api/executor' && req.method === 'GET') {
            return json(res, 200, { enabled: true, ...executor.status(who) });
          }
          if (url.pathname === '/api/executor' && req.method === 'DELETE') {
            await executor.disconnect(who);
            return json(res, 200, { enabled: true, ...executor.status(who) });
          }
          if (url.pathname === '/api/executor/connect' && req.method === 'POST') {
            const { base } = (await body()) as { base?: unknown };
            // The browser names the page's origin on a POST, and the console checked it.
            const started = await executor.connect(
              who,
              header('origin') ?? '',
              typeof base === 'string' ? base : '',
            );
            return json(res, 'error' in started ? 400 : 200, started);
          }
          if (url.pathname === '/api/executor/callback' && req.method === 'GET') {
            const location = await executor.callback(who, url.searchParams);
            return void res.writeHead(302, { location, 'cache-control': 'no-store' }).end();
          }
          return json(res, 404, { error: 'not found' });
        }
        if (url.pathname === '/api/secrets' || url.pathname === '/api/secrets/move') {
          if (!secrets) return json(res, 404, { error: 'this deployment has no secret store' });
          // The console says who is asking, from the signed-in account.
          const who: SecretUser = {
            id: header('x-chorus-user-id') ?? '',
            name: decodeURIComponent(header('x-chorus-user-name') ?? '') || 'Someone',
            owner: header('x-chorus-user-owner') === '1',
          };
          const listing = async () => ({
            ready: secrets.ready(),
            secrets: secrets.list(),
            found: who.owner ? await findCredentials(ops.home) : [],
          });
          if (url.pathname === '/api/secrets/move') {
            if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
            if (!who.owner) return json(res, 403, { error: 'only the owner can move a file' });
            const input = (await body()) as { path?: unknown; shared?: unknown };
            const moved = await moveCredentials(
              ops.home,
              typeof input.path === 'string' ? input.path : '',
              input.shared === true,
              who,
              secrets,
            );
            if (!moved.ok) return json(res, moved.status, { error: moved.error });
            ops.publish({ type: 'fs', t: Date.now() });
            return json(res, 200, { ...(await listing()), moved: moved.value });
          }
          if (req.method === 'GET') return json(res, 200, await listing());
          if (req.method === 'PUT') {
            const input = (await body()) as { name?: unknown; value?: unknown; shared?: unknown };
            const put = await secrets.put(
              {
                name: typeof input.name === 'string' ? input.name : '',
                value: typeof input.value === 'string' && input.value ? input.value : undefined,
                shared: typeof input.shared === 'boolean' ? input.shared : undefined,
              },
              who,
            );
            if (!put.ok) return json(res, put.status, { error: put.error });
            return json(res, 200, await listing());
          }
          if (req.method === 'DELETE') {
            const gone = await secrets.remove(url.searchParams.get('name') ?? '', who);
            if (!gone.ok) return json(res, gone.status, { error: gone.error });
            return json(res, 200, await listing());
          }
          return json(res, 405, { error: 'method not allowed' });
        }
        if (url.pathname === '/api/file' && req.method === 'PUT') {
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of req as AsyncIterable<Buffer>) {
            size += chunk.length;
            if (size > MAX_UPLOAD_BYTES) return json(res, 413, { error: 'file too large' });
            chunks.push(chunk);
          }
          const content = Buffer.concat(chunks);
          // A credential placed as a file can be read by every agent and everyone signed in:
          // the person is told, and offered the secret store, before it is written.
          const reason =
            url.searchParams.get('anyway') === '1' || !/^\/?files\//.test(path)
              ? undefined
              : credentialReason(
                  path.split('/').pop() ?? '',
                  content.length <= 65_536 ? content.toString('utf8') : '',
                );
          if (reason) {
            return json(res, 409, {
              error: `This looks like ${reason}. A file here can be read by every agent and by everyone signed in.`,
              credential: reason,
            });
          }
          // An editor says when it read the file; anything written since is not overwritten.
          const since = url.searchParams.get('since');
          if (since !== null) {
            const now = await writtenAt(ops.home, path);
            if (now === undefined || now !== Math.round(Number(since))) {
              return json(res, 412, {
                error:
                  now === undefined
                    ? 'This file was deleted while you were editing it.'
                    : 'This file was changed on disk while you were editing it.',
                changed: true,
              });
            }
          }
          const written = await writeFileUnder(ops.home, path, content);
          if (!written) return json(res, 400, { error: 'that path cannot be written' });
          ops.publish({ type: 'fs', t: Date.now() });
          return json(res, 200, written);
        }
        if (url.pathname === '/api/file' && req.method === 'DELETE') {
          if (!(await removeFileUnder(ops.home, path))) {
            return json(res, 404, { error: 'not found' });
          }
          ops.publish({ type: 'fs', t: Date.now() });
          return json(res, 200, { ok: true });
        }
        if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' });
        if (url.pathname === '/api/files') {
          return json(res, 200, await listFiles(ops.home, url.searchParams.get('under') ?? ''));
        }
        if (url.pathname === '/api/file/raw') {
          // The file's own bytes: a picture, sound or video to show in place, anything else as
          // a download. A player asks for a part of the file (a Range) when it seeks.
          const found = await locateFileUnder(ops.home, path);
          if (!found) return json(res, 404, { error: 'not found' });
          const headers = {
            'content-type': found.inline ?? 'application/octet-stream',
            'content-disposition': `${found.inline ? 'inline' : 'attachment'}; filename="${found.name.replace(/[^\w.-]/g, '_')}"`,
            'x-content-type-options': 'nosniff',
            'cache-control': 'private, no-cache',
            'accept-ranges': 'bytes',
          };
          const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
          if (range && (range[1] || range[2]) && found.size > 0) {
            // "-500" is the last 500 bytes; "500-" is from byte 500 to the end.
            const start = range[1] ? Number(range[1]) : Math.max(0, found.size - Number(range[2]));
            const end =
              range[1] && range[2] ? Math.min(Number(range[2]), found.size - 1) : found.size - 1;
            if (start > end || start >= found.size) {
              res.writeHead(416, { 'content-range': `bytes */${found.size}` });
              return void res.end();
            }
            res.writeHead(206, {
              ...headers,
              'content-range': `bytes ${start}-${end}/${found.size}`,
              'content-length': end - start + 1,
            });
            createReadStream(found.full, { start, end })
              .on('error', () => res.destroy())
              .pipe(res);
            return;
          }
          res.writeHead(200, { ...headers, 'content-length': found.size });
          createReadStream(found.full)
            .on('error', () => res.destroy())
            .pipe(res);
          return;
        }
        if (url.pathname === '/api/file') {
          const file = await readFileUnder(ops.home, path);
          if (!file) return json(res, 404, { error: 'not found' });
          // A secret's value that a command wrote into a file is not shown in the console.
          return json(res, 200, secrets ? { ...file, content: secrets.scrub(file.content) } : file);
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
  /** The secret store: `SecretStore` for the server here, `Secrets` for the agents. */
  secrets: secretsLayer,
  /** Integrations: `ExecutorStore` for the server here, `Integrations` for the agents. */
  executor: executorLayer,
  server,
};
