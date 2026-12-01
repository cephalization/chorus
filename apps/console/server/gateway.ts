/**
 * Everything the console serves besides its own files, behind sign-in:
 *
 *   /api/auth/*          sign-in, sign-up, sign-out, the current session (public); with single
 *                        sign-on for Executor, the OpenID Connect provider's endpoints too
 *   /api/console/*       people and the invite code
 *   /api/zero/query      named queries, for the sync server
 *   /api/web/*           browser sessions, with WebSockets -> WEB_HOST_URL
 *   /api/*               the runtime's API                -> OPS_URL
 *   /zero/*              the sync server, with WebSockets  -> ZERO_URL
 *
 * The runtime's own ports have no login and are not published; this is the only way in, and it
 * tells the runtime who each request is from. The production server and `vp dev` both use it.
 */
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { Readable } from 'node:stream';
import { makeAuth, type Sso, type User } from './auth.ts';
import { handleQuery } from './query.ts';

export type GatewayOptions = {
  readonly databaseUrl: string;
  readonly publicUrl?: string | undefined;
  /** The path the console is served under, when it is not the top of its address. */
  readonly base?: string | undefined;
  /** Single sign-on for Executor, when the deployment has set its secret. */
  readonly sso?: Sso | undefined;
  readonly ops: URL;
  readonly zero: URL;
  readonly web: URL;
  /** The sandbox's daemon, for the terminals people open; without it there are none. */
  readonly sandbox?: URL | undefined;
  /** The sandbox's preview listener, when the deployment has one. */
  readonly preview?: URL | undefined;
  /** The port this server answers the preview on, and its public address when that differs. */
  readonly previewPort?: number | undefined;
  readonly previewAddress?: string | undefined;
};

export type Gateway = {
  /** Answers the request if it is one of the routes above; false means "serve a file". */
  readonly request: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
  /**
   * The preview: every request and WebSocket on the preview port, passed to the server a
   * worker is showing from its sandbox for the session this browser opened, for signed-in
   * people only.
   */
  readonly preview: {
    readonly request: (req: IncomingMessage, res: ServerResponse) => void;
    readonly upgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
  };
  /** Takes the upgrade if it is for the sync server or a browser session. */
  readonly upgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean;
};

const json = (res: ServerResponse, status: number, body: unknown) =>
  void res
    .writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    .end(JSON.stringify(body));

/** Headers the runtime trusts to say who is asking. Never taken from the browser. */
const identity = (req: IncomingMessage, user: User) => {
  const headers = { ...req.headers };
  delete headers.cookie;
  headers['x-chorus-user-id'] = user.id;
  headers['x-chorus-user-name'] = encodeURIComponent(user.name);
  delete headers['x-chorus-user-owner'];
  if (user.role === 'owner') headers['x-chorus-user-owner'] = '1';
  return headers;
};

/** The cookie that says which session's preview this browser is looking at. */
const PREVIEW_COOKIE = 'chorus-preview';
/** The address on the preview port that picks a session's preview: `?session=<id>`. */
const PREVIEW_OPEN = '/__chorus/open';

const previewSession = (req: IncomingMessage) => {
  const found = new RegExp(`(?:^|;\\s*)${PREVIEW_COOKIE}=([A-Za-z0-9_-]{1,80})`).exec(
    req.headers.cookie ?? '',
  );
  return found?.[1];
};

/**
 * The headers of a request to the previewed server: which session's preview it is for, and
 * the browser's cookies without the console's own, because that server is code a worker
 * started. Its own cookies pass through.
 */
const previewHeaders = (req: IncomingMessage) => {
  const headers: IncomingMessage['headers'] = { ...req.headers };
  delete headers['x-chorus-preview'];
  const session = previewSession(req);
  if (session) headers['x-chorus-preview'] = session;
  const kept = (headers.cookie ?? '')
    .split(';')
    .map((c) => c.trim())
    .filter((c) => c && !/^(__Secure-|__Host-)?chorus[.-]/i.test(c));
  if (kept.length) headers.cookie = kept.join('; ');
  else delete headers.cookie;
  return headers;
};

/**
 * Whether a request that changes something came from a page of the console itself. A browser
 * names the page's origin on such requests; one from another origin (the previewed server is
 * on this host under another port, and gets the same cookies) is refused. Requests with no
 * Origin are not from a page.
 */
const sameOrigin = (req: IncomingMessage, sockets = false) => {
  // A socket is opened with GET, and a browser sends cookies with it from any page on this
  // host, so its origin is checked like that of a request that changes something.
  if (!sockets && (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS')) {
    return true;
  }
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = req.headers['x-forwarded-host'] ?? req.headers.host;
  try {
    return new URL(origin).host === (Array.isArray(host) ? host[0] : host);
  } catch {
    return false;
  }
};

/** Forward one HTTP request and stream the answer back. */
const forward = (
  req: IncomingMessage,
  res: ServerResponse,
  target: URL,
  path: string,
  headers: IncomingMessage['headers'],
) => {
  const upstream = httpRequest(
    { host: target.hostname, port: target.port, path, method: req.method, headers },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'upstream unavailable' }));
  });
  req.pipe(upstream);
};

/** Replay a WebSocket upgrade upstream, then join the two sockets. */
const tunnel = (
  socket: Duplex,
  head: Buffer,
  target: URL,
  path: string,
  headers: IncomingMessage['headers'],
) => {
  const upstream = httpRequest({
    host: target.hostname,
    port: target.port,
    path,
    method: 'GET',
    headers,
  });
  upstream.on('upgrade', (answer, peer, peerHead) => {
    const lines = Object.entries(answer.headers).flatMap(([name, value]) =>
      (Array.isArray(value) ? value : [value ?? '']).map((v) => `${name}: ${v}`),
    );
    socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join('\r\n')}\r\n\r\n`);
    if (peerHead.length) socket.write(peerHead);
    if (head.length) peer.write(head);
    peer.pipe(socket).pipe(peer);
    const close = () => {
      peer.destroy();
      socket.destroy();
    };
    peer.on('error', close).on('close', close);
    socket.on('error', close).on('close', close);
  });
  upstream.on('response', (answer) => {
    socket.end(`HTTP/1.1 ${answer.statusCode ?? 502} ${answer.statusMessage ?? ''}\r\n\r\n`);
  });
  upstream.on('error', () => socket.destroy());
  upstream.end();
};

export const makeGateway = async (options: GatewayOptions): Promise<Gateway> => {
  const auth = await makeAuth(options);

  const consoleApi = async (req: IncomingMessage, res: ServerResponse, url: URL) => {
    if (url.pathname === '/api/console/status') {
      return json(res, 200, {
        hasUsers: await auth.hasUsers(),
        // Whether the deployment has a sandbox for terminals; who may use them is checked
        // when one is opened.
        terminals: options.sandbox !== undefined,
        // Where the preview is: an address when one was configured, otherwise a port on this host.
        preview: options.preview
          ? { url: options.previewAddress ?? null, port: options.previewPort ?? null }
          : null,
      });
    }
    const user = await auth.user(req.headers);
    if (!user) return json(res, 401, { error: 'sign in first' });
    if (user.role !== 'owner') return json(res, 403, { error: 'only the owner can do this' });
    if (url.pathname === '/api/console/people' && req.method === 'GET') {
      return json(res, 200, { people: await auth.people(), invite: await auth.invite() });
    }
    if (url.pathname === '/api/console/people' && req.method === 'DELETE') {
      await auth.remove(url.searchParams.get('id') ?? '');
      return json(res, 200, { people: await auth.people() });
    }
    if (url.pathname === '/api/console/invite' && req.method === 'POST') {
      return json(res, 200, { invite: await auth.newInvite() });
    }
    json(res, 404, { error: 'not found' });
  };

  return {
    request: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://console');
      const path = url.pathname;
      if (!path.startsWith('/api/') && !path.startsWith('/zero/')) return false;
      // The sync server's own request is exempt: it is not from a page, and it carries the
      // Origin of the browser it is asking for, under the sync server's host.
      if (path !== '/api/zero/query' && !sameOrigin(req)) {
        json(res, 403, { error: 'this request did not come from the console' });
        return true;
      }
      if (path.startsWith('/api/auth/')) {
        await auth.handle(req, res);
        return true;
      }
      if (path.startsWith('/api/console/')) {
        await consoleApi(req, res, url);
        return true;
      }
      // Asked by the sync server, not by a browser: it says what a named query reads, and
      // returns no rows.
      if (path === '/api/zero/query' && req.method === 'POST') {
        const answer = await handleQuery(
          new Request(`http://console${req.url}`, {
            method: 'POST',
            headers: req.headers as Record<string, string>,
            body: Readable.toWeb(req) as ReadableStream,
            duplex: 'half',
          } as RequestInit),
        );
        res.writeHead(answer.status, { 'content-type': 'application/json' });
        res.end(await answer.text());
        return true;
      }
      const user = await auth.user(req.headers);
      if (!user) {
        json(res, 401, { error: 'sign in first' });
        return true;
      }
      if (path === '/api/terminals' || path === '/api/terminals/kill') {
        // A terminal is a shell in the sandbox with everything the workers have there,
        // including the tokens people placed in the workspace. Every account may open one.
        if (!options.sandbox) {
          json(res, 404, { error: 'this deployment has no sandbox' });
        } else {
          forward(req, res, options.sandbox, path.slice('/api'.length), {
            'content-type': 'application/json',
            ...(req.headers['content-length']
              ? { 'content-length': req.headers['content-length'] }
              : {}),
          });
        }
        return true;
      }
      const target = path.startsWith('/api/web/')
        ? options.web
        : path.startsWith('/api/')
          ? options.ops
          : // The sync server accepts one leading path segment, so the prefix passes straight through.
            options.zero;
      forward(req, res, target, `${path}${url.search}`, identity(req, user));
      return true;
    },

    preview: {
      request: (req, res) => {
        const target = options.preview;
        if (!target) return void res.writeHead(404).end();
        void auth.user(req.headers).then(
          (user) => {
            if (!user) {
              res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
              return void res.end('Sign in to the console first, then open the preview again.');
            }
            // Several sessions can each have a preview, on this one address. Opening one from
            // its session records which, in a cookie, and every request after it goes there.
            const url = new URL(req.url ?? '/', 'http://preview');
            if (url.pathname === PREVIEW_OPEN) {
              const session = url.searchParams.get('session') ?? '';
              if (!/^[A-Za-z0-9_-]{1,80}$/.test(session)) return void res.writeHead(400).end();
              res.writeHead(302, {
                'set-cookie': `${PREVIEW_COOKIE}=${session}; Path=/; HttpOnly; SameSite=Lax`,
                location: '/',
                'cache-control': 'no-store',
              });
              return void res.end();
            }
            forward(req, res, target, req.url ?? '/', previewHeaders(req));
          },
          () => void res.writeHead(500).end(),
        );
      },
      upgrade: (req, socket, head) => {
        const target = options.preview;
        if (!target) return void socket.destroy();
        void auth.user(req.headers).then(
          (user) => {
            if (!user) return void socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
            tunnel(socket, head, target, req.url ?? '/', previewHeaders(req));
          },
          () => socket.destroy(),
        );
      },
    },

    upgrade: (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://console');
      const session = url.pathname.startsWith('/api/web/');
      const terminal = url.pathname === '/api/terminal';
      if (!session && !terminal && !url.pathname.startsWith('/zero/')) return false;
      if (!sameOrigin(req, true)) {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return true;
      }
      void auth
        .user(req.headers)
        .then((user) => {
          if (!user) return void socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
          if (terminal) {
            if (!options.sandbox) {
              return void socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
            }
            // Only what a socket needs goes on: the sandbox is not given the console's cookies.
            const { cookie: _cookie, authorization: _auth, ...passed } = req.headers;
            return tunnel(socket, head, options.sandbox, `/terminal${url.search}`, passed);
          }
          if (session) {
            // Who joins a session is who is signed in, whatever the address said.
            url.searchParams.set('participant', user.id);
            url.searchParams.set('name', user.name);
            // Only the owner's account is marked as the owner, whatever the address said.
            url.searchParams.delete('owner');
            if (user.role === 'owner') url.searchParams.set('owner', '1');
          }
          tunnel(
            socket,
            head,
            session ? options.web : options.zero,
            `${url.pathname}${url.search}`,
            identity(req, user),
          );
        })
        .catch(() => socket.destroy());
      return true;
    },
  };
};
