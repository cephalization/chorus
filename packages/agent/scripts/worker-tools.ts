/**
 * The worker's tools against the real services, without a model:
 *   SANDBOX_URL=http://127.0.0.1:8070 node packages/agent/scripts/worker-tools.ts https://example.com
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigProvider, Effect, Layer } from 'effect';
import { Sandbox, WebFetch, WorkerEnvironment, WorkerSandbox } from '../src/index.ts';

const url = process.argv[2] ?? 'https://nodejs.org/en/about/previous-releases';
const timed = <A, E>(label: string, effect: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const began = Date.now();
    const result = yield* Effect.result(effect);
    console.log(`\n== ${label} (${Date.now() - began} ms)`);
    return result._tag === 'Success' ? result.success : console.log('FAILED', result.failure);
  });

const program = Effect.gen(function* () {
  const web = yield* WebFetch;
  const sandbox = yield* WorkerSandbox;
  const page = yield* timed(`web_fetch ${url}`, web.fetch(url));
  if (page)
    console.log(
      `${page.contentType}, ${page.text.length} chars, truncated=${page.truncated}\n${page.text.slice(0, 300)}`,
    );
  yield* timed(
    'web_fetch of a private address',
    web.fetch('http://169.254.169.254/latest/meta-data/'),
  );
  const run = yield* timed(
    'bash',
    sandbox.exec(
      'cd /work 2>/dev/null; pwd; git --version; curl -s -o /dev/null -w "%{http_code}\\n" https://example.com',
    ),
  );
  console.log(run);
});

const home = mkdtempSync(join(tmpdir(), 'chorus-tools-'));
await Effect.runPromise(
  program.pipe(
    Effect.provide(WorkerEnvironment.pipe(Layer.provide(Sandbox.justBash))),
    Effect.provide(
      Layer.succeed(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv({ env: { CHORUS_HOME: home, ...process.env } }),
      ),
    ),
    Effect.scoped,
  ),
);
