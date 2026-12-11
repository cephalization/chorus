import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, open, readFile, readdir, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Secrets, type SecretInfo, type SecretsTaken } from '@chorus/core';
import { Config, Context, Effect, Layer, Option, Redacted, Schedule } from 'effect';
import postgres from 'postgres';

/**
 * The secret store. A secret is a name and a value: the name is the environment variable a
 * worker's command gets it as, and the value is kept encrypted in the operations database
 * (schema `vault`, which the sync server does not follow) under a key only the runtime holds.
 *
 * Values leave this module in two ways only: into the environment of one command (`take`),
 * and never back to a browser. `scrub` removes them from text on its way to a model, a
 * transcript or the console.
 */

/** A name is an environment variable's name. */
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** Variables that change how every program in the sandbox runs: not names for a secret. */
const RESERVED = new Set([
  'PATH',
  'HOME',
  'USER',
  'SHELL',
  'PWD',
  'IFS',
  'ENV',
  'BASH_ENV',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'NODE_OPTIONS',
]);
/** Shorter values would be taken out of ordinary text by `scrub`. */
const MIN_VALUE = 8;
const MAX_VALUE = 16_384;

export type SecretUser = {
  readonly id: string;
  readonly name: string;
  /** The deployment's owner. */
  readonly owner: boolean;
};

type Stored = SecretInfo & { readonly value: string };

/**
 * The forms a value can appear in besides itself: URL-encoded, and base64 (plain and
 * URL-safe) wherever the value starts in the encoded bytes, as in a basic-auth header where
 * it follows a user name. A base64 form is the part of the encoding that depends on the
 * value alone, whatever comes before and after it.
 */
export const forms = (value: string): ReadonlyArray<string> => {
  const out = new Set<string>([value]);
  const url = encodeURIComponent(value);
  if (url !== value) out.add(url);
  const bytes = Buffer.from(value, 'utf8');
  for (let before = 0; before < 3; before++) {
    const encoded = Buffer.concat([Buffer.alloc(before), bytes])
      .toString('base64')
      .replace(/=+$/, '');
    // The first characters also encode the bytes before the value; the last, the byte after.
    const start = [0, 2, 3][before]!;
    const end = (before + bytes.length) % 3 === 0 ? encoded.length : encoded.length - 1;
    const stable = encoded.slice(start, end);
    if (stable.length >= MIN_VALUE) {
      out.add(stable);
      out.add(stable.replaceAll('+', '-').replaceAll('/', '_'));
    }
  }
  return [...out];
};

/** What the sandbox puts after output it cut short (services/sandbox/server.mjs). */
const CUT = '\n… (';

/**
 * A function that replaces every form of every value with `[secret NAME]`. Longer forms go
 * first, so that a value containing another is replaced whole. Output that was cut short can
 * end in the first part of a value: that part is replaced too.
 */
export const makeScrubber = (
  secrets: ReadonlyArray<{ readonly name: string; readonly value: string }>,
): ((text: string) => string) => {
  const found = secrets
    .flatMap((s) => forms(s.value).map((form) => ({ form, mark: `[secret ${s.name}]` })))
    .sort((a, b) => b.form.length - a.form.length);
  if (found.length === 0) return (text) => text;
  return (text) => {
    if (!text) return text;
    let out = text;
    for (const { form, mark } of found) {
      if (out.includes(form)) out = out.replaceAll(form, mark);
    }
    if (out.includes(CUT)) {
      for (const { form, mark } of found) {
        for (let n = form.length - 1; n >= 6; n--) {
          const cut = form.slice(0, n) + CUT;
          if (out.includes(cut)) {
            out = out.replaceAll(cut, mark + CUT);
            break;
          }
        }
      }
    }
    return out;
  };
};

/** AES-256-GCM with a nonce per value: `v1.<nonce>.<tag>.<ciphertext>`, each part base64url. */
export const encrypt = (key: Buffer, value: string) => {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const text = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return ['v1', nonce, cipher.getAuthTag(), text]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
    .join('.');
};

export const decrypt = (key: Buffer, sealed: string) => {
  const [version, nonce, tag, text] = sealed.split('.');
  if (version !== 'v1' || !nonce || !tag || text === undefined)
    throw new Error('not a sealed value');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(nonce, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(text, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
};

/**
 * The key values are encrypted with: `SECRETS_KEY` (32 bytes, base64) when set, otherwise a
 * file in `dir` that is made the first time. `dir` is the runtime's own, not the workspace.
 */
export const loadKey = async (configured: string | undefined, dir: string): Promise<Buffer> => {
  if (configured) {
    const key = Buffer.from(configured, 'base64');
    if (key.length !== 32) throw new Error('SECRETS_KEY must be 32 bytes, base64-encoded');
    return key;
  }
  const path = join(dir, 'secrets.key');
  const read = async () => {
    const key = Buffer.from((await readFile(path, 'utf8')).trim(), 'base64');
    if (key.length !== 32) throw new Error(`${path} does not hold a 32-byte key`);
    return key;
  };
  try {
    return await read();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await mkdir(dir, { recursive: true });
  try {
    // `wx`: another process that got here first keeps its key.
    const file = await open(path, 'wx', 0o600);
    await file.writeFile(randomBytes(32).toString('base64'));
    await file.close();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return read();
};

/** Where the rows are kept. */
export type SecretRows = {
  readonly load: () => Promise<ReadonlyArray<Stored>>;
  readonly save: (secret: Stored) => Promise<void>;
  readonly remove: (name: string) => Promise<void>;
  readonly used: (
    names: ReadonlyArray<string>,
    t: number,
    sessionId: string | null,
  ) => Promise<void>;
};

/** Rows in memory: for tests, and for nothing else. */
export const memoryRows = (): SecretRows => {
  const rows = new Map<string, Stored>();
  return {
    load: async () => [...rows.values()],
    save: async (secret) => void rows.set(secret.name, secret),
    remove: async (name) => void rows.delete(name),
    used: async () => {},
  };
};

const postgresRows = (url: string, key: Buffer): SecretRows & { close: () => Promise<void> } => {
  const sql = postgres(url, { max: 2, onnotice: () => {}, connect_timeout: 10 });
  let prepared: Promise<unknown> | undefined;
  const prepare = () =>
    (prepared ??= sql
      .unsafe(
        `create schema if not exists vault;
         create table if not exists vault.secret (
           name text primary key,
           owner_id text not null,
           owner text not null,
           shared boolean not null default false,
           value text not null,
           created_at double precision not null,
           updated_at double precision not null,
           last_used_at double precision,
           last_used_in text
         );`,
      )
      .catch((error: unknown) => {
        prepared = undefined;
        throw error;
      }));
  return {
    load: async () => {
      await prepare();
      const rows = await sql`select * from vault.secret order by name`;
      return rows.flatMap((row): Stored[] => {
        try {
          return [
            {
              name: row.name as string,
              ownerId: row.owner_id as string,
              owner: row.owner as string,
              shared: row.shared as boolean,
              value: decrypt(key, row.value as string),
              createdAt: row.created_at as number,
              updatedAt: row.updated_at as number,
              lastUsedAt: (row.last_used_at as number | null) ?? null,
              lastUsedIn: (row.last_used_in as string | null) ?? null,
            },
          ];
        } catch {
          // Sealed with another key (the key file was replaced): it cannot be used or shown.
          console.warn(`secret ${String(row.name)} cannot be decrypted with this key; skipped`);
          return [];
        }
      });
    },
    save: async (s) => {
      await prepare();
      await sql`
        insert into vault.secret (name, owner_id, owner, shared, value, created_at, updated_at, last_used_at, last_used_in)
        values (${s.name}, ${s.ownerId}, ${s.owner}, ${s.shared}, ${encrypt(key, s.value)}, ${s.createdAt}, ${s.updatedAt}, ${s.lastUsedAt}, ${s.lastUsedIn})
        on conflict (name) do update set
          owner_id = excluded.owner_id, owner = excluded.owner, shared = excluded.shared,
          value = excluded.value, updated_at = excluded.updated_at`;
    },
    remove: async (name) => {
      await prepare();
      await sql`delete from vault.secret where name = ${name}`;
    },
    used: async (names, t, sessionId) => {
      if (names.length === 0) return;
      await sql`update vault.secret set last_used_at = ${t}, last_used_in = ${sessionId} where name in ${sql(names as string[])}`;
    },
    close: () => sql.end({ timeout: 2 }),
  };
};

export type SecretInput = {
  readonly name: string;
  /** Left out: keep the value and change only `shared`. */
  readonly value?: string | undefined;
  readonly shared?: boolean | undefined;
};
export type SecretAnswer<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly status: number; readonly error: string };

const refuse = (status: number, error: string) => ({ ok: false, status, error }) as const;
const info = ({ value: _value, ...rest }: Stored): SecretInfo => rest;

export type SecretStoreService = {
  /** False until the rows have been read, and for good when there is no database. */
  readonly ready: () => boolean;
  readonly list: () => ReadonlyArray<SecretInfo>;
  /** Add a secret, or replace the value or the sharing of one of your own. */
  readonly put: (input: SecretInput, who: SecretUser) => Promise<SecretAnswer<SecretInfo>>;
  /** Delete one of your own; the deployment's owner can delete anyone's. */
  readonly remove: (name: string, who: SecretUser) => Promise<SecretAnswer<null>>;
  readonly take: (
    names: ReadonlyArray<string>,
    use: {
      readonly sessionId: string | undefined;
      readonly askerId: string | undefined;
      /** Accounts whose owners allowed their secrets for anyone's work in this conversation. */
      readonly allowedIds?: ReadonlySet<string> | undefined;
    },
  ) => SecretsTaken;
  readonly scrub: (text: string) => string;
};

/** The store over some rows. `rows` undefined: there is nowhere to keep secrets. */
export const makeSecretStore = (
  rows: SecretRows | undefined,
  now: () => number = Date.now,
): SecretStoreService & { readonly load: () => Promise<void> } => {
  const held = new Map<string, Stored>();
  let ready = false;
  let scrub: (text: string) => string = (text) => text;
  const changed = () => void (scrub = makeScrubber([...held.values()]));
  return {
    load: async () => {
      if (!rows) return;
      const loaded = await rows.load();
      held.clear();
      for (const s of loaded) held.set(s.name, s);
      changed();
      ready = true;
    },
    ready: () => ready,
    list: () => [...held.values()].map(info).sort((a, b) => a.name.localeCompare(b.name)),
    put: async (input, who) => {
      if (!rows || !ready)
        return refuse(503, 'Secrets need the operations database, which is not answering.');
      if (!who.id) return refuse(401, 'Sign in first.');
      const name = input.name.trim();
      if (!NAME.test(name) || RESERVED.has(name.toUpperCase())) {
        return refuse(
          400,
          'A name is an environment variable: letters, digits and underscores, not starting with a digit, and not one the shell itself uses (PATH, HOME, …).',
        );
      }
      const before = held.get(name);
      if (before && before.ownerId !== who.id) {
        return refuse(403, `${name} belongs to ${before.owner}. Only they can change it.`);
      }
      const value = input.value ?? before?.value;
      if (value === undefined) return refuse(400, 'Give the value.');
      if (value.length < MIN_VALUE || value.length > MAX_VALUE || value.includes('\0')) {
        return refuse(400, `A value is ${MIN_VALUE} to ${MAX_VALUE} characters.`);
      }
      const t = now();
      const next: Stored = {
        name,
        ownerId: who.id,
        owner: who.name,
        shared: input.shared ?? before?.shared ?? false,
        value,
        createdAt: before?.createdAt ?? t,
        updatedAt: t,
        lastUsedAt: before?.lastUsedAt ?? null,
        lastUsedIn: before?.lastUsedIn ?? null,
      };
      await rows.save(next);
      held.set(name, next);
      changed();
      return { ok: true, value: info(next) };
    },
    remove: async (name, who) => {
      if (!rows || !ready)
        return refuse(503, 'Secrets need the operations database, which is not answering.');
      const before = held.get(name);
      if (!before) return refuse(404, 'No such secret.');
      if (before.ownerId !== who.id && !who.owner) {
        return refuse(
          403,
          `${name} belongs to ${before.owner}. Only they or the owner can delete it.`,
        );
      }
      await rows.remove(name);
      held.delete(name);
      changed();
      return { ok: true, value: null };
    },
    take: (names, use) => {
      const env: Record<string, string> = {};
      const refused: string[] = [];
      const given: string[] = [];
      for (const name of new Set(names)) {
        const secret = held.get(name);
        if (!secret) {
          const known = [...held.keys()].sort();
          refused.push(
            `There is no secret named ${JSON.stringify(name)}. ${
              known.length
                ? `The secrets that exist: ${known.join(', ')}.`
                : 'No secrets have been added.'
            }`,
          );
        } else if (
          !secret.shared &&
          secret.ownerId !== use.askerId &&
          !use.allowedIds?.has(secret.ownerId)
        ) {
          refused.push(
            `The secret ${name} belongs to ${secret.owner} and is only for work ${secret.owner} asked for from the console. ${secret.owner} can allow their accounts for work in this session (in the menu at the top of the session, or by saying so here), or allow this secret for everyone's work in Settings.`,
          );
        } else {
          env[name] = secret.value;
          given.push(name);
        }
      }
      // All or nothing: a command is not run with some of what it named.
      if (refused.length) return { env: {}, refused };
      if (given.length) {
        const t = now();
        for (const name of given) {
          held.set(name, { ...held.get(name)!, lastUsedAt: t, lastUsedIn: use.sessionId ?? null });
        }
        void rows?.used(given, t, use.sessionId ?? null).catch(() => {});
      }
      return { env, refused };
    },
    scrub: (text) => scrub(text),
  };
};

/** The whole store: what the console's requests are answered from. */
export class SecretStore extends Context.Service<SecretStore, SecretStoreService>()(
  '@chorus/ops/SecretStore',
) {}

export const settings = Config.all({
  database: Config.Redacted('OPS_DATABASE_URL').pipe(Config.option),
  key: Config.Redacted('SECRETS_KEY').pipe(Config.option),
  dir: Config.String('SECRETS_DIR').pipe(Config.withDefault(join(homedir(), '.config', 'chorus'))),
});

/**
 * The store on the operations database, as the console's side (`SecretStore`) and the agents'
 * side (`Secrets`). Without a database there are no secrets and none can be added.
 */
export const secretsLayer = Layer.unwrap(
  Effect.gen(function* () {
    const c = yield* settings;
    const provide = (store: SecretStoreService) =>
      Layer.mergeAll(
        Layer.succeed(SecretStore, SecretStore.of(store)),
        Layer.succeed(Secrets, { list: store.list, take: store.take, scrub: store.scrub }),
      );
    if (Option.isNone(c.database)) return provide(makeSecretStore(undefined));
    const url = Redacted.value(c.database.value);
    const key = yield* Effect.tryPromise(() =>
      loadKey(Option.isSome(c.key) ? Redacted.value(c.key.value) : undefined, resolve(c.dir)),
    ).pipe(
      Effect.catch((error) =>
        Effect.as(
          Effect.logWarning('secrets are off: no key', String(error.cause)),
          undefined as Buffer | undefined,
        ),
      ),
    );
    if (!key) return provide(makeSecretStore(undefined));
    const rows = yield* Effect.acquireRelease(
      Effect.sync(() => postgresRows(url, key)),
      (rows) => Effect.promise(() => rows.close().catch(() => {})),
    );
    const store = makeSecretStore(rows);
    yield* Effect.forkScoped(
      Effect.tryPromise(() => store.load()).pipe(
        Effect.retry({ schedule: Schedule.spaced('2 seconds') }),
        Effect.andThen(Effect.logInfo('secret store ready', { secrets: store.list().length })),
        Effect.ignore,
      ),
    );
    return provide(store);
  }),
);

/** A file under /files that looks like it holds a credential. Never its contents. */
export type FoundCredential = {
  /** Relative to the workspace, e.g. `files/.env`. */
  readonly path: string;
  readonly reason: string;
  /** The names of the `NAME=value` lines in it that can be moved into the store. */
  readonly names: ReadonlyArray<string>;
};

const CREDENTIAL_NAMES: ReadonlyArray<[RegExp, string]> = [
  [/^\.env(\.(?!example$|sample$|template$).+)?$/i, 'an environment file'],
  [/\.(pem|key|p12|pfx)$/i, 'a key file'],
  [/^id_(rsa|dsa|ecdsa|ed25519)$/, 'an SSH private key'],
  [/^\.(npmrc|netrc|pypirc)$/, 'a file tools read credentials from'],
  [/^credentials(\..+)?$/i, 'a credentials file'],
];
const CREDENTIAL_TEXT: ReadonlyArray<[RegExp, string]> = [
  [/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/, 'a GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}/, 'a GitHub token'],
  [/\bsk-[A-Za-z0-9_-]{20,}/, 'an API key'],
  [/\bxox[abpr]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS access key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
];

/** Why a file of this name and text looks like a credential, if it does. */
export const credentialReason = (name: string, text: string): string | undefined =>
  CREDENTIAL_NAMES.find(([pattern]) => pattern.test(name))?.[1] ??
  CREDENTIAL_TEXT.find(([pattern]) => pattern.test(text))?.[1];

/** The `NAME=value` lines of an environment file, quotes and `export` removed. */
export const envLines = (text: string): ReadonlyArray<{ name: string; value: string }> =>
  text.split(/\r?\n/).flatMap((line) => {
    const found = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!found) return [];
    const raw = found[2]!;
    const quoted = /^(['"])(.*)\1$/.exec(raw);
    return [{ name: found[1]!, value: quoted ? quoted[2]! : raw }];
  });

const MAX_SCANNED = 500;
const MAX_SCANNED_BYTES = 64 * 1024;

/** Every file under `<home>/files` that looks like a credential. */
export const findCredentials = async (home: string): Promise<FoundCredential[]> => {
  const out: FoundCredential[] = [];
  let seen = 0;
  const walk = async (dir: string, relative: string, depth: number): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (seen >= MAX_SCANNED) return;
      const path = `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (depth < 4 && entry.name !== 'node_modules' && entry.name !== '.git') {
          await walk(join(dir, entry.name), path, depth + 1);
        }
        continue;
      }
      if (!entry.isFile()) continue;
      seen++;
      const size = (await stat(join(dir, entry.name)).catch(() => undefined))?.size ?? 0;
      const text =
        size <= MAX_SCANNED_BYTES
          ? await readFile(join(dir, entry.name), 'utf8').catch(() => '')
          : '';
      const reason = credentialReason(entry.name, text);
      if (!reason) continue;
      out.push({
        path,
        reason,
        names: envLines(text)
          .filter((line) => line.value.length >= MIN_VALUE && NAME.test(line.name))
          .map((line) => line.name),
      });
    }
  };
  await walk(join(home, 'files'), 'files', 0);
  return out.sort((a, b) => a.path.localeCompare(b.path));
};

/**
 * Put the `NAME=value` lines of a file under /files into the store and delete the file. The
 * file stays when any line could not be stored.
 */
export const moveCredentials = async (
  home: string,
  path: string,
  shared: boolean,
  who: SecretUser,
  store: SecretStoreService,
): Promise<SecretAnswer<ReadonlyArray<string>>> => {
  const found = (await findCredentials(home)).find((f) => f.path === path);
  if (!found) return refuse(404, 'No such file.');
  const full = join(home, found.path);
  const lines = envLines(await readFile(full, 'utf8').catch(() => '')).filter((line) =>
    found.names.includes(line.name),
  );
  if (lines.length === 0) return refuse(400, 'That file has no NAME=value lines to move.');
  for (const line of lines) {
    const put = await store.put({ name: line.name, value: line.value, shared }, who);
    if (!put.ok) return put;
  }
  await rm(full);
  return { ok: true, value: lines.map((line) => line.name) };
};
