import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Config, Context, Effect, Layer, Semaphore } from 'effect';
import { Bash, ReadWriteFs } from 'just-bash';

export type ExecResult = {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
};

const clip = (s: string, max: number) =>
  s.length <= max ? s : `${s.slice(0, max)}\n… (${s.length - max} more characters)`;

/**
 * The workspace every agent shares: a shell over one filesystem. Agents read conversations
 * from it and leave notes for each other in it. Swap the layer for a real sandbox (a
 * container, a microVM) without touching the agents.
 */
export class Sandbox extends Context.Service<
  Sandbox,
  {
    /** Run a shell command. Each call is a fresh shell; only the filesystem persists. */
    readonly exec: (command: string) => Effect.Effect<ExecResult>;
  }
>()('@teno/agent/Sandbox') {
  /**
   * just-bash: a bash interpreter in this process with no binaries and no network, rooted at
   * TENO_HOME (so `/conversations` is the inbox). It cannot reach outside that directory.
   *
   * Commands run one at a time across all agents: concurrent writes through just-bash's
   * disk-backed filesystem never settle (measured with just-bash 3.6.1).
   */
  static readonly justBash = Layer.effect(
    Sandbox,
    Effect.gen(function* () {
      const home = resolve(yield* Config.String('TENO_HOME').pipe(Config.withDefault('.teno')));
      const timeoutMs = yield* Config.Int('SANDBOX_TIMEOUT_MS').pipe(Config.withDefault(10_000));
      const maxOutput = yield* Config.Int('SANDBOX_MAX_OUTPUT').pipe(Config.withDefault(8_000));
      yield* Effect.promise(() => mkdir(resolve(home, 'notes'), { recursive: true }));
      const fs = new ReadWriteFs({ root: home });
      const lock = yield* Semaphore.make(1);
      return Sandbox.of({
        exec: (command) =>
          lock
            .withPermit(
              Effect.tryPromise((signal) => new Bash({ fs, cwd: '/' }).exec(command, { signal })),
            )
            .pipe(
              Effect.map((r): ExecResult => ({
                stdout: clip(r.stdout, maxOutput),
                stderr: clip(r.stderr, maxOutput),
                exitCode: r.exitCode,
              })),
              Effect.timeout(timeoutMs),
              Effect.catch((error) =>
                Effect.succeed<ExecResult>({
                  stdout: '',
                  stderr: `sandbox: ${String(error)}`,
                  exitCode: 124,
                }),
              ),
              Effect.withSpan('sandbox.exec', { attributes: { 'input.value': command } }),
            ),
      });
    }),
  );
}
