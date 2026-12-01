import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { Secrets } from '@chorus/core';
import { Config, Context, Effect, Layer, Option, Semaphore } from 'effect';
import { Bash, ReadWriteFs } from 'just-bash';

/** A git checkout: its top directory, the branch it is on, and where its origin is. */
export type Checkout = {
  readonly dir: string;
  readonly branch: string | null;
  readonly origin: string | null;
};

export type ExecResult = {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  /** Asked for with `where`: the git checkout the command's shell was in when it ended. */
  readonly checkout?: Checkout | undefined;
};

export type ExecOptions = {
  /** Give up after this long; sandboxes cap it at their own maximum. */
  readonly timeoutMs?: number | undefined;
  /**
   * Variables for this one command: the values of the secrets it named. They are not part of
   * the command line, so they are in no trace, and the output is scrubbed of them.
   */
  readonly env?: Readonly<Record<string, string>> | undefined;
  /**
   * Also report the git checkout the command ended in. Only the sandbox service does; a
   * sandbox that cannot simply leaves `checkout` out.
   */
  readonly where?: boolean | undefined;
};

/**
 * A note the worker wrote, read without a shell so the speaker does not spend the room's time
 * fetching it. The path comes from the worker, which reads untrusted pages, so only a regular
 * file inside `<home>/notes` is read, and links are resolved before that is checked: a link
 * out of the notes directory, or a path to anything else in the workspace, reads as nothing.
 */
export const readNote = async (
  home: string,
  path: string,
  maxChars: number,
): Promise<string | undefined> => {
  try {
    if (path.includes('\0')) return undefined;
    const notes = await realpath(resolve(home, 'notes'));
    const full = await realpath(resolve(home, path.replace(/^\/+/, '')));
    if (!full.startsWith(notes + sep) || !(await stat(full)).isFile()) return undefined;
    return clip(await readFile(full, 'utf8'), maxChars);
  } catch {
    return undefined;
  }
};

/**
 * Where a path the worker named is on this machine: `/notes/a.png`, `/work/x`, `/files/y` (or
 * the same under `/data`). Undefined unless it is a regular file inside one of those three
 * directories of the workspace once links are resolved.
 */
export const workspaceFile = async (home: string, path: string): Promise<string | undefined> => {
  try {
    if (path.includes('\0')) return undefined;
    const base = await realpath(resolve(home));
    const inside = path.replace(/^\/data(?=\/)/, '').replace(/^\/+/, '');
    const top = inside.split('/')[0] ?? '';
    if (!['notes', 'work', 'files'].includes(top)) return undefined;
    const full = await realpath(resolve(base, inside));
    const root = await realpath(resolve(base, top));
    if (!full.startsWith(root + sep) || !(await stat(full)).isFile()) return undefined;
    return full;
  } catch {
    return undefined;
  }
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
    readonly exec: (command: string, options?: ExecOptions) => Effect.Effect<ExecResult>;
  }
>()('@chorus/agent/Sandbox') {
  /**
   * just-bash: a bash interpreter in this process with no binaries and no network, rooted at
   * CHORUS_HOME (so `/conversations` is the inbox). It cannot reach outside that directory.
   *
   * Commands run one at a time across all agents: concurrent writes through just-bash's
   * disk-backed filesystem never settle (measured with just-bash 3.6.1).
   */
  static readonly justBash = Layer.effect(
    Sandbox,
    Effect.gen(function* () {
      const home = resolve(yield* Config.String('CHORUS_HOME').pipe(Config.withDefault('.chorus')));
      const timeoutMs = yield* Config.Int('SANDBOX_TIMEOUT_MS').pipe(Config.withDefault(10_000));
      const maxOutput = yield* Config.Int('SANDBOX_MAX_OUTPUT').pipe(Config.withDefault(8_000));
      yield* Effect.promise(() => mkdir(resolve(home, 'notes'), { recursive: true }));
      yield* Effect.promise(() => mkdir(resolve(home, 'files'), { recursive: true }));
      const fs = new ReadWriteFs({ root: home });
      const lock = yield* Semaphore.make(1);
      const secrets = yield* Secrets;
      return Sandbox.of({
        exec: (command, options) =>
          lock
            .withPermit(
              Effect.tryPromise((signal) =>
                new Bash({ fs, cwd: '/' }).exec(command, {
                  signal,
                  ...(options?.env ? { env: { ...options.env } } : {}),
                }),
              ),
            )
            .pipe(
              // Scrubbed before it is cut, so that a cut cannot leave part of a value.
              Effect.map((r): ExecResult => ({
                stdout: clip(secrets.scrub(r.stdout), maxOutput),
                stderr: clip(secrets.scrub(r.stderr), maxOutput),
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

/**
 * Where the background worker runs commands. It is a separate seam from `Sandbox` because the
 * two have different jobs: the speaker needs a shell that answers in milliseconds, the worker
 * needs real tools (git, package managers, compilers) and the network. Both see the same files.
 */
export class WorkerSandbox extends Context.Service<WorkerSandbox, Sandbox['Service']>()(
  '@chorus/agent/WorkerSandbox',
) {
  /**
   * A sandbox service over HTTP (`services/sandbox`): `POST <url>/exec` runs the whole command
   * line in a real bash, in a container that shares the workspace volume and holds no secrets.
   */
  static readonly remote = (url: string) =>
    Layer.effect(
      WorkerSandbox,
      Effect.gen(function* () {
        const timeoutMs = yield* Config.Int('WORKER_SANDBOX_TIMEOUT_MS').pipe(
          Config.withDefault(120_000),
        );
        const maxOutput = yield* Config.Int('WORKER_SANDBOX_MAX_OUTPUT').pipe(
          Config.withDefault(16_000),
        );
        const secrets = yield* Secrets;
        return WorkerSandbox.of({
          exec: (command, options) => {
            const limit = options?.timeoutMs ?? timeoutMs;
            return Effect.tryPromise(async (signal) => {
              const res = await fetch(`${url.replace(/\/$/, '')}/exec`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  command,
                  timeoutMs: limit,
                  ...(options?.env ? { env: options.env } : {}),
                  ...(options?.where ? { where: true } : {}),
                }),
                // The service enforces the limit; this only covers a service that stopped answering.
                signal: AbortSignal.any([signal, AbortSignal.timeout(limit + 15_000)]),
              });
              const body = (await res.json()) as Partial<Omit<ExecResult, 'checkout'>> & {
                checkout?: Partial<Checkout>;
                timedOut?: boolean;
                error?: string;
              };
              if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
              return body;
            }).pipe(
              Effect.map((r): ExecResult => ({
                stdout: clip(secrets.scrub(r.stdout ?? ''), maxOutput),
                stderr: clip(
                  secrets.scrub(
                    r.timedOut
                      ? `${r.stderr ?? ''}\ntimed out after ${limit} ms and was killed`
                      : (r.stderr ?? ''),
                  ),
                  maxOutput,
                ),
                exitCode: r.exitCode ?? 1,
                ...(typeof r.checkout?.dir === 'string'
                  ? {
                      checkout: {
                        dir: r.checkout.dir,
                        branch: r.checkout.branch ?? null,
                        origin: r.checkout.origin ?? null,
                      },
                    }
                  : {}),
              })),
              Effect.catch((error) =>
                Effect.succeed<ExecResult>({
                  stdout: '',
                  stderr: secrets.scrub(
                    `sandbox: ${error.cause instanceof Error ? error.cause.message : String(error)}`,
                  ),
                  exitCode: 125,
                }),
              ),
              Effect.withSpan('sandbox.exec', { attributes: { 'input.value': command } }),
            );
          },
        });
      }),
    );

  /** The worker uses the speaker's sandbox: no real tools, no network from the shell. */
  static readonly shared = Layer.effect(WorkerSandbox, Sandbox);

  /** `SANDBOX_URL` set: the sandbox service. Unset: the shared in-process shell. */
  static readonly layer = Layer.unwrap(
    Effect.gen(function* () {
      const url = yield* Config.String('SANDBOX_URL').pipe(Config.option);
      if (Option.isSome(url) && url.value) return WorkerSandbox.remote(url.value);
      yield* Effect.logWarning(
        'SANDBOX_URL is not set: the worker shares the in-process shell (no git, installs, or network)',
      );
      return WorkerSandbox.shared;
    }),
  );
}
