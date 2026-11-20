import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { InboxFeed } from '@teno/conversations';
import { Activity } from '@teno/core';
import { Config, Context, Effect, Layer, Option, Stream } from 'effect';
import { fingerprint, listFiles, readFileUnder } from './files.ts';
import { emptyState, reduce, type Info, type OpsEvent, type OpsState } from './state.ts';

export * from './state.ts';
export { listFiles, readFileUnder, type FileContent, type FileInfo } from './files.ts';

/** The folded state plus a way to hear each event as it lands. */
export class OpsStore extends Context.Service<
  OpsStore,
  {
    readonly state: OpsState;
    readonly home: string;
    readonly publish: (event: OpsEvent) => void;
    readonly subscribe: (listener: (event: OpsEvent) => void) => () => void;
  }
>()('@teno/ops/OpsStore') {}

const info = Config.all({
  agent: Config.String('AGENT_NAME').pipe(Config.withDefault('Teno')),
  release: Config.String('RELEASE').pipe(Config.withDefault('local')),
  llmKey: Config.Redacted('LLM_API_KEY').pipe(
    Config.orElse(() => Config.Redacted('FIREWORKS_API_KEY')),
    Config.option,
  ),
  model: Config.String('LLM_MODEL').pipe(
    Config.withDefault('accounts/fireworks/models/deepseek-v4p1-flash'),
  ),
  gateKey: Config.Redacted('TYPESAFE_API_KEY').pipe(Config.option),
  gateModel: Config.String('GATE_MODEL').pipe(Config.withDefault('jev-latest')),
  sttUrl: Config.String('STT_URL').pipe(Config.withDefault('http://stt:5092/v1')),
  ttsUrl: Config.String('TTS_URL').pipe(Config.withDefault('http://tts:8000/v1')),
  home: Config.String('TENO_HOME').pipe(Config.withDefault('.teno')),
});

const store = Layer.effect(
  OpsStore,
  Effect.gen(function* () {
    const c = yield* info;
    const agents = Option.isSome(c.llmKey);
    const about: Info = {
      agent: c.agent,
      release: c.release,
      model: agents ? c.model : null,
      gates: !agents ? 'off' : Option.isSome(c.gateKey) ? c.gateModel : 'heuristics',
      sttUrl: c.sttUrl,
      ttsUrl: c.ttsUrl,
      home: resolve(c.home),
      node: process.version,
      pid: process.pid,
    };
    const state = emptyState(about, Date.now());
    const listeners = new Set<(event: OpsEvent) => void>();
    return OpsStore.of({
      state,
      home: about.home,
      publish: (event) => {
        reduce(state, event);
        for (const listener of listeners) listener(event);
      },
      subscribe: (listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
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
 * The operations API, on OPS_PORT (off when unset). It serves everything the agents hear, say
 * and write, with no authentication: keep it on a private network and put the console, or
 * your own proxy, in front of it.
 *
 *   GET /api/events          server-sent events: one `snapshot`, then every event
 *   GET /api/state           the same snapshot as JSON
 *   GET /api/files           every file under TENO_HOME
 *   GET /api/file?path=      one file's contents
 */
const server = (options: OpsOptions) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const port = yield* Config.Int('OPS_PORT').pipe(Config.option);
      if (Option.isNone(port)) return;
      const ops = yield* OpsStore;
      const feed = yield* InboxFeed;

      yield* Effect.forkScoped(
        Stream.fromPubSub(feed).pipe(
          Stream.runForEach(({ conversationId, event }) =>
            Effect.sync(() => ops.publish({ type: 'feed', conversationId, event })),
          ),
        ),
      );

      // Process samples, and a cheap poll for file changes (agents write through their sandbox).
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

      const handle = async (req: IncomingMessage, res: ServerResponse) => {
        const url = new URL(req.url ?? '/', 'http://ops');
        if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' });
        if (url.pathname === '/api/state') return json(res, 200, ops.state);
        if (url.pathname === '/api/files') return json(res, 200, await listFiles(ops.home));
        if (url.pathname === '/api/file') {
          const file = await readFileUnder(ops.home, url.searchParams.get('path') ?? '');
          return file ? json(res, 200, file) : json(res, 404, { error: 'not found' });
        }
        if (url.pathname === '/api/events') {
          res.writeHead(200, {
            'content-type': 'text/event-stream',
            'cache-control': 'no-store',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
          });
          const send = (name: string, data: unknown) =>
            void res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
          send('snapshot', ops.state);
          const stop = ops.subscribe((event) => send('event', event));
          const beat = setInterval(() => void res.write(': beat\n\n'), 15_000);
          req.on('close', () => {
            stop();
            clearInterval(beat);
          });
          return;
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
 *   Ops.activity   provides Activity (what the runtime emits) and the store behind the API
 *   Ops.server     serves it; needs the InboxFeed
 */
export const Ops = {
  activity: Layer.effect(
    Activity,
    Effect.map(OpsStore, (ops) => ({ emit: ops.publish })),
  ).pipe(Layer.provideMerge(store)),
  server,
};
