/**
 * The console in production: the built app, the query endpoint the sync server calls, and two
 * pass-throughs so the browser only ever talks to this origin.
 *
 *   /                    the app (dist/)
 *   /api/zero/query      named queries, for the sync server
 *   /api/web/*           browser sessions, with WebSockets -> WEB_HOST_URL
 *   /api/*               the runtime's file API           -> OPS_URL
 *   /zero/*              the sync server, with WebSockets  -> ZERO_URL
 *
 * No login: bind it to a private address or put your own proxy in front.
 */
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { brotliCompress, constants } from 'node:zlib';
import { handleQuery } from './query.ts';

const compress = (raw: Buffer) =>
  promisify(brotliCompress)(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });

const port = Number(process.env.PORT ?? 3000);
const dist = resolve(process.env.CONSOLE_DIST ?? 'dist');
const ops = new URL(process.env.OPS_URL ?? 'http://teno:8090');
const zero = new URL(process.env.ZERO_URL ?? 'http://zero:4848');
const web = new URL(process.env.WEB_HOST_URL ?? 'http://teno:8091');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
};

const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg', '.map']);
/** Compressed copies of the build's text files, made on first request and kept. */
const compressed = new Map<string, Promise<Buffer>>();

const serveFile = async (
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  cache: string,
) => {
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile()) return false;
  const headers = {
    'content-type': TYPES[extname(path)] ?? 'application/octet-stream',
    'cache-control': cache,
    vary: 'accept-encoding',
  };
  const brotli = /\bbr\b/.test(String(req.headers['accept-encoding'] ?? ''));
  if (brotli && COMPRESSIBLE.has(extname(path)) && info.size > 1024) {
    const key = `${path}:${info.mtimeMs}`;
    let body = compressed.get(key);
    if (!body) {
      body = readFile(path).then((raw) => compress(raw));
      compressed.set(key, body);
    }
    const bytes = await body;
    res.writeHead(200, { ...headers, 'content-encoding': 'br', 'content-length': bytes.length });
    res.end(bytes);
    return true;
  }
  res.writeHead(200, { ...headers, 'content-length': info.size });
  createReadStream(path).pipe(res);
  return true;
};

/** Forward one HTTP request and stream the answer back. */
const forward = (req: IncomingMessage, res: ServerResponse, target: URL, path: string) => {
  const upstream = httpRequest(
    { host: target.hostname, port: target.port, path, method: req.method, headers: req.headers },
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

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://console');
  const path = url.pathname;
  void (async () => {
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
      return void res.end(await answer.text());
    }
    if (path.startsWith('/api/web/')) return forward(req, res, web, `${path}${url.search}`);
    if (path.startsWith('/api/')) return forward(req, res, ops, `${path}${url.search}`);
    // The sync server accepts one leading path segment, so the prefix passes straight through.
    if (path.startsWith('/zero/')) return forward(req, res, zero, `${path}${url.search}`);
    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405).end();
    const file = join(dist, normalize(decodeURIComponent(path)));
    if (file.startsWith(dist) && path !== '/') {
      const immutable = path.startsWith('/assets/');
      const cache = immutable ? 'public, max-age=31536000, immutable' : 'no-cache';
      if (await serveFile(req, res, file, cache)) return;
      // A missing asset is a 404, not the app: a stale tab should fail loudly and reload.
      if (immutable) return void res.writeHead(404).end();
    }
    if (!(await serveFile(req, res, join(dist, 'index.html'), 'no-cache'))) {
      res.writeHead(404).end();
    }
  })().catch((error: unknown) => {
    console.error(error);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
});

// WebSockets, to the sync server or a browser session: replay the upgrade upstream, then join
// the two sockets.
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://console');
  const target = url.pathname.startsWith('/zero/')
    ? zero
    : url.pathname.startsWith('/api/web/')
      ? web
      : undefined;
  if (!target) return void socket.destroy();
  const upstream = httpRequest({
    host: target.hostname,
    port: target.port,
    path: `${url.pathname}${url.search}`,
    method: 'GET',
    headers: req.headers,
  });
  upstream.on('upgrade', (answer, peer, peerHead) => {
    const headers = Object.entries(answer.headers).flatMap(([name, value]) =>
      (Array.isArray(value) ? value : [value ?? '']).map((v) => `${name}: ${v}`),
    );
    socket.write(`HTTP/1.1 101 Switching Protocols\r\n${headers.join('\r\n')}\r\n\r\n`);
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
});

server.listen(port, '0.0.0.0', () => console.log(`console listening on ${port}`));
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    server.closeAllConnections();
    server.close(() => process.exit(0));
  });
}
