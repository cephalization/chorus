import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Config, Context, Effect, Layer, Option, Semaphore } from 'effect';
import { Bash, ReadWriteFs } from 'just-bash';

export type ExecResult = {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
};

export type ExecOptions = {
  /** Give up after this long; sandboxes cap it at their own maximum. */
  readonly timeoutMs?: number | undefined;
};

export type ReadOptions = {
  /** Read at most this many characters; the rest is replaced with a count of what was left. */
  readonly maxChars?: number | undefined;
};

/**
 * Everything outside the workspace: `..`, and any absolute path that is not the root itself.
 * Agents name workspace paths as `/notes/x.md`, so those are resolved inside the root; a path
 * that climbs out of it is refused rather than followed.
 */
export const workspacePath = (root: string, path: string): string | undefined => {
  if (path.includes('\0')) return undefined;
  const rooted = resolve(root, path.replace(/^\/+/, ''));
  return rooted === root || rooted.startsWith(`${root}/`) ? rooted : undefined;
};

const trimmed = (text: string, maxChars: number) =>
  text.length <= maxChars
    ? text
    : `${text.slice(0, maxChars)}\n… (${text.length - maxChars} more characters)`;

/** The reader and the janitor the in-process workspace uses, over the same root as the shell. */
export const workspaceFiles = (home: string) => {
  const read = (path: string, options?: ReadOptions) =>
    Effect.tryPromise({
      try: async () => {
        const at = workspacePath(home, path);
        if (at === undefined) throw new Error(`${path} is outside the workspace`);
        return trimmed(await readFile(at, 'utf8'), options?.maxChars ?? 8_000);
      },
      catch: (error) => new Error(`sandbox: ${String(error)}`),
    }).pipe(Effect.catch(() => Effect.succeed('')));
  const remove = (path: string) =>
    Effect.tryPromise({
      try: async () => {
        const at = workspacePath(home, path);
        if (at === undefined) return;
        await rm(at, { recursive: true, force: true });
      },
      catch: () => undefined,
    }).pipe(Effect.ignore);
  const list = (path: string) =>
    Effect.tryPromise({
      try: async () => {
        const at = workspacePath(home, path);
        if (at === undefined) return [];
        const names = await readdir(at);
        const stats = await Promise.all(
          names.map(async (name) => ({
            name,
            // A directory is not a file an agent can read; say which is which.
            dir: (await stat(join(at, name)).catch(() => undefined))?.isDirectory() ?? false,
          })),
        );
        return stats
          .sort((a, b) => a.name.localeCompare(b.name))
          .map(({ name, dir }) => (dir ? `${name}/` : name));
      },
      catch: () => [],
    }).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
  return { read, remove, list };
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
    /**
     * Read a file of the workspace directly, without a shell. The agents' own files are small
     * (transcripts and notes), so a reader needs no sandbox and no round trip: it is what lets
     * a note be put in front of the speaker without costing the room seconds of silence.
     */
    readonly read: (path: string, options?: ReadOptions) => Effect.Effect<string>;
    /** Delete one file, or one directory, of the workspace. Missing paths are not an error. */
    readonly remove: (path: string) => Effect.Effect<void>;
    /** Names directly inside a workspace directory. Missing directories read as empty. */
    readonly list: (path: string) => Effect.Effect<ReadonlyArray<string>>;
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
        ...workspaceFiles(home),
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

/**
 * Where the background worker runs commands. It is a separate seam from `Sandbox` because the
 * two have different jobs: the speaker needs a shell that answers in milliseconds, the worker
 * needs real tools (git, package managers, compilers) and the network. Both see the same files.
 */
export class WorkerSandbox extends Context.Service<WorkerSandbox, Sandbox['Service']>()(
  '@teno/agent/WorkerSandbox',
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
        // The worker container's files are the same volume this process reads: it mounts the
        // workspace too, so a reader here needs no HTTP round trip.
        const home = resolve(yield* Config.String('TENO_HOME').pipe(Config.withDefault('.teno')));
        return WorkerSandbox.of({
          ...workspaceFiles(home),
          exec: (command, options) => {
            const limit = options?.timeoutMs ?? timeoutMs;
            return Effect.tryPromise(async (signal) => {
              const res = await fetch(`${url.replace(/\/$/, '')}/exec`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ command, timeoutMs: limit }),
                // The service enforces the limit; this only covers a service that stopped answering.
                signal: AbortSignal.any([signal, AbortSignal.timeout(limit + 15_000)]),
              });
              const body = (await res.json()) as Partial<ExecResult> & {
                timedOut?: boolean;
                error?: string;
              };
              if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
              return body;
            }).pipe(
              Effect.map((r): ExecResult => ({
                stdout: clip(r.stdout ?? '', maxOutput),
                stderr: clip(
                  r.timedOut
                    ? `${r.stderr ?? ''}\ntimed out after ${limit} ms and was killed`
                    : (r.stderr ?? ''),
                  maxOutput,
                ),
                exitCode: r.exitCode ?? 1,
              })),
              Effect.catch((error) =>
                Effect.succeed<ExecResult>({
                  stdout: '',
                  stderr: `sandbox: ${error.cause instanceof Error ? error.cause.message : String(error)}`,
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
