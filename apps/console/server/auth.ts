/**
 * Sign-in for the console: accounts with an email and a password, kept in the `auth` schema of
 * the operations database (the sync server only follows `public`, so none of this is synced).
 *
 * The first account made is the owner. After that an account can only be made with the invite
 * code, which the owner reads and replaces in the console. Sessions are cookies; everything
 * the console serves except the app itself and the sign-in endpoints asks for one.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { getMigrations } from 'better-auth/db/migration';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';
import pg from 'pg';

export type Role = 'owner' | 'member';
export type User = {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
};
export type Person = User & { readonly createdAt: number };

/** The header a new account's invite code is sent in. */
export const INVITE_HEADER = 'x-chorus-invite';

export type Auth = {
  /** Answers /api/auth/*. */
  readonly handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  /** Who a request's cookie belongs to, if anyone. */
  readonly user: (headers: IncomingHttpHeaders) => Promise<User | undefined>;
  readonly hasUsers: () => Promise<boolean>;
  readonly people: () => Promise<ReadonlyArray<Person>>;
  readonly remove: (id: string) => Promise<void>;
  readonly invite: () => Promise<string>;
  readonly newInvite: () => Promise<string>;
};

const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const makeAuth = async (options: {
  readonly databaseUrl: string;
  /** The address people open the console at, when it is fixed (enables secure cookies on HTTPS). */
  readonly publicUrl?: string | undefined;
}): Promise<Auth> => {
  const pool = new pg.Pool({
    connectionString: options.databaseUrl,
    options: '-c search_path=auth',
    max: 5,
  });
  pool.on('error', (error) => console.error('auth database', error.message));
  for (let attempt = 0; ; attempt++) {
    try {
      await pool.query('create schema if not exists auth');
      break;
    } catch (error) {
      if (attempt === 0) console.log('waiting for the auth database:', String(error));
      await sleep(2000);
    }
  }
  await pool.query(
    'create table if not exists auth.console_setting (key text primary key, value text not null)',
  );

  /** A value made once and kept: the cookie signing secret, the invite code. */
  const setting = async (key: string, make: () => string) => {
    await pool.query(
      'insert into auth.console_setting (key, value) values ($1, $2) on conflict (key) do nothing',
      [key, make()],
    );
    const found = await pool.query<{ value: string }>(
      'select value from auth.console_setting where key = $1',
      [key],
    );
    return found.rows[0]!.value;
  };
  const makeInvite = () => randomBytes(9).toString('base64url');
  const invite = () => setting('invite', makeInvite);
  const count = async () =>
    (await pool.query<{ n: number }>('select count(*)::int as n from auth."user"')).rows[0]!.n;

  const auth = betterAuth({
    database: pool,
    secret: await setting('secret', () => randomBytes(32).toString('base64url')),
    ...(options.publicUrl ? { baseURL: options.publicUrl } : {}),
    // The console is opened at several addresses (localhost, a LAN name, a tunnel), so a request
    // is trusted when its Origin is the address it was sent to.
    trustedOrigins: (request) => {
      const host = request?.headers.get('x-forwarded-host') ?? request?.headers.get('host');
      return host ? [`http://${host}`, `https://${host}`] : [];
    },
    emailAndPassword: { enabled: true, minPasswordLength: 8 },
    user: {
      additionalFields: {
        role: { type: 'string', defaultValue: 'member', input: false },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      // Most requests are answered from the signed cookie, without asking the database.
      cookieCache: { enabled: true, maxAge: 300 },
    },
    advanced: { cookiePrefix: 'chorus' },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/sign-up/email') return;
        // The first account is the owner's and needs no code.
        if ((await count()) === 0) return;
        const code = ctx.headers?.get(INVITE_HEADER) ?? '';
        if (!code || !same(code, await invite())) {
          throw new APIError('FORBIDDEN', { message: 'That invite code is not valid.' });
        }
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => ({
            data: { ...user, role: (await count()) === 0 ? 'owner' : 'member' },
          }),
        },
      },
    },
  });

  const migrations = await getMigrations(auth.options);
  await migrations.runMigrations();

  const handler = toNodeHandler(auth);
  return {
    handle: (req, res) => handler(req, res),
    user: async (headers) => {
      if (!headers.cookie) return undefined;
      const session = await auth.api
        .getSession({ headers: fromNodeHeaders(headers) })
        .catch(() => null);
      if (!session) return undefined;
      const { id, name, email } = session.user;
      const role = (session.user as { role?: string }).role === 'owner' ? 'owner' : 'member';
      return { id, name, email, role };
    },
    hasUsers: async () => (await count()) > 0,
    people: async () => {
      const found = await pool.query<{
        id: string;
        name: string;
        email: string;
        role: string;
        createdAt: Date;
      }>('select id, name, email, role, "createdAt" from auth."user" order by "createdAt" asc');
      return found.rows.map((row) => ({
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role === 'owner' ? 'owner' : 'member',
        createdAt: row.createdAt.getTime(),
      }));
    },
    remove: async (id) => {
      // Sessions and credentials go with the account (they reference it, on delete cascade).
      await pool.query(`delete from auth."user" where id = $1 and role <> 'owner'`, [id]);
    },
    invite,
    newInvite: async () => {
      const next = makeInvite();
      await pool.query(
        `insert into auth.console_setting (key, value) values ('invite', $1)
         on conflict (key) do update set value = excluded.value`,
        [next],
      );
      return next;
    },
  };
};
