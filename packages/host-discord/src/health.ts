import { createServer } from 'node:http';
import { Effect, Layer, Option } from 'effect';
import { BotConfig } from './config.ts';
import { GuildState } from './guild-state.ts';

/** Optional liveness/readiness on $PORT. Readiness never claims voice (UDP/DAVE) works. */
export const HealthServer = Layer.effectDiscard(
  Effect.gen(function* () {
    const { port } = yield* BotConfig;
    if (Option.isNone(port)) return;
    const state = yield* GuildState;
    yield* Effect.acquireRelease(
      Effect.callback<ReturnType<typeof createServer>>((resume) => {
        const server = createServer((req, res) => {
          if (req.url === '/healthz') return void res.writeHead(200).end('ok');
          if (req.url === '/readyz') {
            const ready = Effect.runSync(state.isReady);
            return void res.writeHead(ready ? 200 : 503).end(ready ? 'ready' : 'not ready');
          }
          res.writeHead(404).end();
        });
        server.listen(port.value, '0.0.0.0', () => resume(Effect.succeed(server)));
      }),
      (server) => Effect.sync(() => void server.close()),
    );
    yield* Effect.logInfo('health server listening', { port: port.value });
  }),
);
