import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { Integrations, type IntegrationTool } from '@chorus/core';
import { Config, Context, Effect, Layer, Option, Redacted } from 'effect';
import postgres from 'postgres';
import { decrypt, encrypt, loadKey, settings } from './secrets.ts';

/**
 * Integrations, kept in Executor (https://executor.sh): a service of its own in the stack
 * where people add apps (an API, a remote MCP server), the accounts those apps sign in with,
 * and skills. It has one MCP endpoint with a fixed list of tools, and its own sign-in.
 *
 * Each console account connects to it once, with OAuth: the console sends the browser to
 * Executor's consent page, Executor sends it back with a code, and the runtime exchanges the
 * code for an access token and a refresh token. Those are kept encrypted in the operations
 * database (schema `vault`, next to the secrets) and never leave this module: a worker's call
 * is made here, with the connection of the person the work is for.
 *
 * Executor is reached at two addresses: `url` from this process (http://executor:4400 in the
 * compose stack) and `publicUrl` from a browser. The token endpoint and the MCP endpoint
 * answer on either; the addresses a browser is sent to, and the `resource` a token is for,
 * are the public ones.
 */

export type Grant = {
  /** The console account this connection belongs to. */
  readonly accountId: string;
  readonly name: string;
  /** The OAuth client that was registered for this connection; refreshing needs it. */
  readonly clientId: string;
  readonly access: string;
  readonly refresh: string;
  /** When the access token stops working, in milliseconds. */
  readonly expiresAt: number;
  /** The Executor organization the connection is in, by name. */
  readonly organization: string;
  /** Executor's approval mode for it: calls only run unattended when it is `automatic`. */
  readonly mode: string;
  readonly connectedAt: number;
};

/** Where the connections are kept. */
export type GrantRows = {
  readonly load: () => Promise<ReadonlyArray<Grant>>;
  readonly save: (grant: Grant) => Promise<void>;
  readonly remove: (accountId: string) => Promise<void>;
};

/** Rows in memory: for tests, and for nothing else. */
export const memoryGrants = (): GrantRows => {
  const rows = new Map<string, Grant>();
  return {
    load: async () => [...rows.values()],
    save: async (grant) => void rows.set(grant.accountId, grant),
    remove: async (accountId) => void rows.delete(accountId),
  };
};

const postgresGrants = (url: string, key: Buffer): GrantRows & { close: () => Promise<void> } => {
  const sql = postgres(url, { max: 1, onnotice: () => {}, connect_timeout: 10 });
  let prepared: Promise<unknown> | undefined;
  const prepare = () =>
    (prepared ??= sql
      .unsafe(
        `create schema if not exists vault;
         create table if not exists vault.executor_grant (
           account_id text primary key,
           value text not null
         );`,
      )
      .catch((error: unknown) => {
        prepared = undefined;
        throw error;
      }));
  return {
    load: async () => {
      await prepare();
      const rows = await sql<{ value: string }[]>`select value from vault.executor_grant`;
      return rows.flatMap((row) => {
        try {
          return [JSON.parse(decrypt(key, row.value)) as Grant];
        } catch {
          // Sealed with another key: the person connects again.
          return [];
        }
      });
    },
    save: async (grant) => {
      await prepare();
      const value = encrypt(key, JSON.stringify(grant));
      await sql`insert into vault.executor_grant (account_id, value) values (${grant.accountId}, ${value})
                on conflict (account_id) do update set value = excluded.value`;
    },
    remove: async (accountId) => {
      await prepare();
      await sql`delete from vault.executor_grant where account_id = ${accountId}`;
    },
    close: () => sql.end({ timeout: 2 }),
  };
};

export type ExecutorUser = { readonly id: string; readonly name: string; readonly owner: boolean };

export type ExecutorStatus = {
  /** Where a browser opens Executor. */
  readonly url: string;
  readonly connected: boolean;
  readonly organization: string | null;
  readonly mode: string | null;
  readonly connectedAt: number | null;
  /** For the owner: every account that has connected. */
  readonly people?: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly connectedAt: number;
  }>;
};

export type ExecutorService = {
  readonly status: (who: ExecutorUser) => ExecutorStatus;
  /**
   * Start connecting `who`: the address to send their browser to. `origin` and `base` are the
   * console's own address as that browser sees it; Executor sends the browser back there.
   */
  readonly connect: (
    who: ExecutorUser,
    origin: string,
    base: string,
  ) => Promise<{ readonly url: string } | { readonly error: string }>;
  /** Finish connecting: the address to send the browser on to, which says how it went. */
  readonly callback: (who: ExecutorUser, query: URLSearchParams) => Promise<string>;
  readonly disconnect: (who: ExecutorUser) => Promise<void>;
  readonly call: (
    tool: IntegrationTool,
    args: Record<string, unknown>,
    accountId: string | undefined,
  ) => Promise<{ readonly ok: boolean; readonly text: string }>;
  readonly load: () => Promise<void>;
};

export class ExecutorStore extends Context.Service<ExecutorStore, ExecutorService>()(
  '@chorus/ops/ExecutorStore',
) {}

type Pending = {
  readonly accountId: string;
  readonly name: string;
  readonly verifier: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly back: string;
  readonly t: number;
};

const PENDING_FOR = 10 * 60_000;
/** A tool's answer is cut to this many characters before a model reads it. */
const MAX_RESULT = 40_000;
const BASE = /^(\/[A-Za-z0-9._~-]+)*$/;
const urlsafe = (bytes: Buffer) => bytes.toString('base64url');

/** The text of a tool's result: its text parts, or the structured value when it has none. */
const resultText = (result: {
  content?: ReadonlyArray<{ type?: string; text?: string }>;
  structuredContent?: unknown;
}) => {
  const text = (result.content ?? [])
    .flatMap((part) => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : []))
    .join('\n');
  const all = text || JSON.stringify(result.structuredContent ?? null);
  return all.length > MAX_RESULT
    ? `${all.slice(0, MAX_RESULT)}\n… (cut: ${all.length - MAX_RESULT} more characters. Ask for less, or filter in an execute program.)`
    : all;
};

export const makeExecutor = (options: {
  /** Executor's address from this process. */
  readonly url: string;
  /** Executor's address from a browser. */
  readonly publicUrl: string;
  readonly rows: GrantRows;
  readonly fetch?: typeof fetch;
}): ExecutorService => {
  const inner = options.url.replace(/\/+$/, '');
  const outer = options.publicUrl.replace(/\/+$/, '');
  const request = options.fetch ?? fetch;
  /** What tokens are for. Approvals are automatic: nobody is at the worker to answer one. */
  const resource = `${outer}/mcp?elicitation_mode=automatic`;
  const grants = new Map<string, Grant>();
  const pending = new Map<string, Pending>();
  /** One MCP session per account, started on its first call. */
  const sessions = new Map<string, string>();
  /** Refresh tokens are used once: an account's refreshes run one at a time. */
  const refreshing = new Map<string, Promise<Grant | undefined>>();

  const form = async (path: string, fields: Record<string, string>) => {
    const res = await request(`${inner}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(fields).toString(),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok, status: res.status, body };
  };

  const fresh = (accountId: string): Promise<Grant | undefined> => {
    const grant = grants.get(accountId);
    if (!grant) return Promise.resolve(undefined);
    if (grant.expiresAt - 60_000 > Date.now()) return Promise.resolve(grant);
    return refresh(grant);
  };

  const refresh = (grant: Grant): Promise<Grant | undefined> => {
    const running = refreshing.get(grant.accountId);
    if (running) return running;
    const next = (async () => {
      const answer = await form('/api/auth/oauth2/token', {
        grant_type: 'refresh_token',
        refresh_token: grant.refresh,
        client_id: grant.clientId,
        resource,
      });
      if (!answer.ok) {
        // Refused outright (revoked in Executor, or its data was reset): the connection is over.
        if (answer.status >= 400 && answer.status < 500) {
          grants.delete(grant.accountId);
          sessions.delete(grant.accountId);
          await options.rows.remove(grant.accountId).catch(() => {});
          return undefined;
        }
        throw new Error(`Executor answered ${answer.status} to a token refresh`);
      }
      const { access_token: access, refresh_token: next } = answer.body;
      if (typeof access !== 'string') throw new Error('Executor gave no access token');
      const renewed: Grant = {
        ...grant,
        access,
        refresh: typeof next === 'string' ? next : grant.refresh,
        expiresAt: Date.now() + Number(answer.body.expires_in ?? 3600) * 1000,
      };
      grants.set(grant.accountId, renewed);
      await options.rows.save(renewed);
      return renewed;
    })().finally(() => refreshing.delete(grant.accountId));
    refreshing.set(grant.accountId, next);
    return next;
  };

  /** One JSON-RPC message to the MCP endpoint; the answer comes as JSON or as an event stream. */
  const post = async (grant: Grant, message: Record<string, unknown>, timeout: number) => {
    const session = sessions.get(grant.accountId);
    const res = await request(`${inner}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${grant.access}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
        ...(session ? { 'mcp-session-id': session } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', ...message }),
      signal: AbortSignal.timeout(timeout),
    });
    const text = await res.text();
    let body: Record<string, unknown> | undefined;
    if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
      for (const line of text.split('\n')) {
        if (!line.startsWith('data:')) continue;
        try {
          const event = JSON.parse(line.slice(5)) as Record<string, unknown>;
          if (event.id === message.id) body = event;
        } catch {
          // Not a message: a comment or a partial line.
        }
      }
    } else if (text) {
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        body = undefined;
      }
    }
    return { status: res.status, session: res.headers.get('mcp-session-id'), body };
  };

  const open = async (grant: Grant) => {
    sessions.delete(grant.accountId);
    const answer = await post(
      grant,
      {
        id: 0,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'chorus', version: '1' },
        },
      },
      20_000,
    );
    if (answer.status === 401 || answer.status === 403) return answer.status;
    if (!answer.session) throw new Error(`Executor answered ${answer.status} to initialize`);
    sessions.set(grant.accountId, answer.session);
    await post(grant, { method: 'notifications/initialized' }, 20_000);
    return 200;
  };

  let nextId = 1;
  const callTool = async (
    accountId: string,
    tool: IntegrationTool,
    args: Record<string, unknown>,
  ): Promise<{ ok: boolean; text: string }> => {
    const gone = {
      ok: false,
      text: 'Their connection to Executor has ended (it was revoked there, or Executor was reset). They can connect again in the console under Settings, Integrations.',
    };
    let grant = await fresh(accountId);
    if (!grant) return gone;
    // A program may run for minutes; the other tools answer at once.
    const timeout = tool === 'execute' || tool === 'call' ? 330_000 : 60_000;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!sessions.has(accountId)) {
        const opened = await open(grant);
        if (opened !== 200) {
          grant = await refresh(grant);
          if (!grant) return gone;
          continue;
        }
      }
      const answer = await post(
        grant,
        { id: nextId++, method: 'tools/call', params: { name: tool, arguments: args } },
        timeout,
      );
      if (answer.status === 401) {
        grant = await refresh(grant);
        if (!grant) return gone;
        sessions.delete(accountId);
        continue;
      }
      if (answer.status === 403) {
        return {
          ok: false,
          text: 'Executor refused: their account no longer has access to the organization.',
        };
      }
      const error = answer.body?.error as { message?: string } | undefined;
      // The session ended on Executor's side (a restart, or idle too long): start another.
      if (
        (answer.status === 400 || answer.status === 404) &&
        (!error || /session/i.test(error.message ?? ''))
      ) {
        sessions.delete(accountId);
        continue;
      }
      if (error) return { ok: false, text: `Executor: ${error.message ?? 'the call failed'}` };
      const result = (answer.body?.result ?? {}) as Parameters<typeof resultText>[0] & {
        isError?: boolean;
        structuredContent?: { status?: string; execution?: { ok?: boolean } };
      };
      // A call or a program that ran and failed is still an answered request: Executor says
      // so inside the result, as does one that stopped to wait for an approval.
      const ran = result.structuredContent;
      const failed =
        result.isError === true ||
        ran?.execution?.ok === false ||
        (ran?.status !== undefined && ran.status !== 'completed');
      return { ok: !failed, text: resultText(result) };
    }
    return { ok: false, text: 'Executor did not accept the call. Try once more.' };
  };

  const statusOf = (who: ExecutorUser): ExecutorStatus => {
    const grant = grants.get(who.id);
    return {
      url: outer,
      connected: grant !== undefined,
      organization: grant?.organization ?? null,
      mode: grant?.mode ?? null,
      connectedAt: grant?.connectedAt ?? null,
      ...(who.owner
        ? {
            people: [...grants.values()]
              .map((g) => ({ id: g.accountId, name: g.name, connectedAt: g.connectedAt }))
              .sort((a, b) => a.connectedAt - b.connectedAt),
          }
        : {}),
    };
  };

  return {
    status: statusOf,

    connect: async (who, origin, base) => {
      if (!who.id) return { error: 'sign in first' };
      let site: URL;
      try {
        site = new URL(origin);
      } catch {
        return { error: 'the request did not say which console it came from' };
      }
      if (!BASE.test(base)) return { error: 'not a console path' };
      const redirectUri = `${site.origin}${base}/api/executor/callback`;
      // A client per connection: Executor registers them freely, and a connection made after
      // Executor's data was reset must not depend on a client that went with it.
      const registered = await request(`${inner}/api/auth/oauth2/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Chorus',
          redirect_uris: [redirectUri],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        }),
        signal: AbortSignal.timeout(20_000),
      }).then(
        async (res) => ((await res.json().catch(() => ({}))) as { client_id?: string }).client_id,
        () => undefined,
      );
      if (!registered) return { error: 'Executor did not answer. Is it running?' };
      const now = Date.now();
      for (const [state, p] of pending) if (now - p.t > PENDING_FOR) pending.delete(state);
      const state = urlsafe(randomBytes(24));
      const verifier = urlsafe(randomBytes(48));
      pending.set(state, {
        accountId: who.id,
        name: who.name,
        verifier,
        clientId: registered,
        redirectUri,
        back: `${site.origin}${base}/settings`,
        t: now,
      });
      const query = new URLSearchParams({
        response_type: 'code',
        client_id: registered,
        redirect_uri: redirectUri,
        scope: 'mcp offline_access',
        state,
        code_challenge: urlsafe(createHash('sha256').update(verifier).digest()),
        code_challenge_method: 'S256',
        resource,
      });
      return { url: `${outer}/api/auth/oauth2/authorize?${query.toString()}` };
    },

    callback: async (who, query) => {
      const state = query.get('state') ?? '';
      const found = pending.get(state);
      pending.delete(state);
      // Only the account that started a connection can finish it.
      if (!found || found.accountId !== who.id || Date.now() - found.t > PENDING_FOR) {
        return '/settings?executor=expired';
      }
      const code = query.get('code');
      if (!code) return `${found.back}?executor=${query.get('error') ? 'declined' : 'failed'}`;
      try {
        const answer = await form('/api/auth/oauth2/token', {
          grant_type: 'authorization_code',
          code,
          client_id: found.clientId,
          code_verifier: found.verifier,
          redirect_uri: found.redirectUri,
          resource,
        });
        const access = answer.body.access_token;
        const refreshToken = answer.body.refresh_token;
        if (!answer.ok || typeof access !== 'string' || typeof refreshToken !== 'string') {
          return `${found.back}?executor=failed`;
        }
        const me = (await request(`${inner}/mcp/whoami`, {
          headers: { authorization: `Bearer ${access}` },
          signal: AbortSignal.timeout(20_000),
        }).then(
          (res) => res.json(),
          () => ({}),
        )) as { organization?: { name?: string }; mode?: string };
        const grant: Grant = {
          accountId: who.id,
          name: who.name,
          clientId: found.clientId,
          access,
          refresh: refreshToken,
          expiresAt: Date.now() + Number(answer.body.expires_in ?? 3600) * 1000,
          organization: me.organization?.name ?? '',
          mode: me.mode ?? '',
          connectedAt: Date.now(),
        };
        await options.rows.save(grant);
        grants.set(who.id, grant);
        sessions.delete(who.id);
        return `${found.back}?executor=connected`;
      } catch {
        return `${found.back}?executor=failed`;
      }
    },

    disconnect: async (who) => {
      const grant = grants.get(who.id);
      grants.delete(who.id);
      sessions.delete(who.id);
      await options.rows.remove(who.id);
      if (!grant) return;
      // Tell Executor too, so that the tokens stop working there; it is not waited on to matter.
      await form('/api/auth/oauth2/revoke', {
        token: grant.refresh,
        client_id: grant.clientId,
      }).catch(() => {});
    },

    call: async (tool, args, accountId) => {
      if (!accountId || !grants.has(accountId)) {
        return {
          ok: false,
          text: 'The person this work is for has not connected their account to Executor, so there are no integrations to use for them. They can connect in the console under Settings, Integrations. Say so; do not look for another way in.',
        };
      }
      try {
        return await callTool(accountId, tool, args);
      } catch (error) {
        return {
          ok: false,
          text: `Executor could not be reached: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    },

    load: async () => {
      for (const grant of await options.rows.load()) grants.set(grant.accountId, grant);
    },
  };
};

const executorSettings = Config.all({
  url: Config.String('EXECUTOR_URL').pipe(Config.option),
  publicUrl: Config.String('EXECUTOR_PUBLIC_URL').pipe(Config.option),
});

/**
 * Executor on the operations database, as the console's side (`ExecutorStore`) and the
 * agents' side (`Integrations`). Without EXECUTOR_URL, a database or a key there are no
 * integrations.
 */
export const executorLayer = Layer.unwrap(
  Effect.gen(function* () {
    const e = yield* executorSettings;
    const c = yield* settings;
    const url = Option.getOrUndefined(e.url)?.trim();
    if (!url || Option.isNone(c.database)) return Layer.empty;
    const key = yield* Effect.tryPromise(() =>
      loadKey(Option.isSome(c.key) ? Redacted.value(c.key.value) : undefined, resolve(c.dir)),
    ).pipe(Effect.catch(() => Effect.succeed(undefined as Buffer | undefined)));
    if (!key) {
      yield* Effect.logWarning('integrations are off: no key to keep connections under');
      return Layer.empty;
    }
    const database = Redacted.value(c.database.value);
    const rows = yield* Effect.acquireRelease(
      Effect.sync(() => postgresGrants(database, key)),
      (rows) => Effect.promise(() => rows.close().catch(() => {})),
    );
    const store = makeExecutor({
      url,
      publicUrl: Option.getOrUndefined(e.publicUrl)?.trim() || url,
      rows,
    });
    yield* Effect.forkScoped(
      Effect.tryPromise(() => store.load()).pipe(
        Effect.retry({ times: 30 }),
        Effect.andThen(Effect.logInfo('integrations ready', { executor: url })),
        Effect.ignore,
      ),
    );
    return Layer.mergeAll(
      Layer.succeed(ExecutorStore, ExecutorStore.of(store)),
      Layer.succeed(Integrations, { enabled: true, call: store.call }),
    );
  }),
);
