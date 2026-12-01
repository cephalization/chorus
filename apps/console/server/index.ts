/**
 * The console in production: the built app, and everything else through the gateway
 * (sign-in, the sync server, the runtime's API and browser sessions). See gateway.ts.
 */
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants } from 'node:zlib';
import { makeGateway } from './gateway.ts';

const compress = (raw: Buffer) =>
  promisify(brotliCompress)(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });

const port = Number(process.env.PORT ?? 3000);
const dist = resolve(process.env.CONSOLE_DIST ?? 'dist');
/** The path the console is served under, when it shares an address: `/chorus`, or nothing. */
const base = (process.env.CONSOLE_BASE ?? '').replace(/\/+$/, '');
if (base && !/^(\/[A-Za-z0-9_-]+)+$/.test(base)) {
  console.error(`CONSOLE_BASE must look like /chorus, not ${JSON.stringify(base)}.`);
  process.exit(1);
}
/**
 * A proxy in front may pass the path through as it is or cut it off first, so both are
 * accepted: requests are handled as if the console were at the top either way.
 */
const unbased = (req: IncomingMessage) => {
  const url = req.url ?? '/';
  if (base && (url === base || url.startsWith(`${base}/`) || url.startsWith(`${base}?`))) {
    const rest = url.slice(base.length);
    req.url = rest.startsWith('/') ? rest : `/${rest}`;
  }
};
/** The page, telling the browser where the console is served from. */
const page = (await readFile(join(dist, 'index.html'), 'utf8').catch(() => '')).replace(
  '<base href="/" />',
  `<base href="${base}/" />`,
);

const databaseUrl = process.env.AUTH_DATABASE_URL;
if (!databaseUrl) {
  console.error('AUTH_DATABASE_URL is not set: the console keeps its accounts in Postgres.');
  process.exit(1);
}
/** Single sign-on for Executor: on when its secret and its address are both set. */
const ssoSecret = process.env.EXECUTOR_SSO_SECRET;
const executorUrl = (process.env.EXECUTOR_PUBLIC_URL ?? '').replace(/\/+$/, '');
const gateway = await makeGateway({
  databaseUrl,
  publicUrl: process.env.CONSOLE_URL || undefined,
  base,
  sso:
    ssoSecret && executorUrl
      ? { clientSecret: ssoSecret, redirectUri: `${executorUrl}/api/auth/callback/sso` }
      : undefined,
  ops: new URL(process.env.OPS_URL ?? 'http://chorus:8090'),
  zero: new URL(process.env.ZERO_URL ?? 'http://zero:4848'),
  web: new URL(process.env.WEB_HOST_URL ?? 'http://chorus:8091'),
  sandbox: process.env.SANDBOX_URL ? new URL(process.env.SANDBOX_URL) : undefined,
  preview: process.env.SANDBOX_PREVIEW_URL ? new URL(process.env.SANDBOX_PREVIEW_URL) : undefined,
  previewPort: Number(process.env.PREVIEW_PUBLIC_PORT ?? process.env.PREVIEW_PORT ?? 3001),
  previewAddress: process.env.PREVIEW_URL || undefined,
});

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

const server = createServer((req, res) => {
  unbased(req);
  const url = new URL(req.url ?? '/', 'http://console');
  const path = url.pathname;
  void (async () => {
    if (await gateway.request(req, res)) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405).end();
    const file = join(dist, normalize(decodeURIComponent(path)));
    if (file.startsWith(dist) && path !== '/' && path !== '/index.html') {
      const immutable = path.startsWith('/assets/');
      const cache = immutable ? 'public, max-age=31536000, immutable' : 'no-cache';
      if (await serveFile(req, res, file, cache)) return;
      // A missing asset is a 404, not the app: a stale tab should fail loudly and reload.
      if (immutable) return void res.writeHead(404).end();
    }
    if (!page) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-cache' });
    res.end(page);
  })().catch((error: unknown) => {
    console.error(error);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
});

server.on('upgrade', (req, socket, head) => {
  unbased(req);
  if (!gateway.upgrade(req, socket, head)) socket.destroy();
});

server.listen(port, '0.0.0.0', () => console.log(`console listening on ${port}`));

// The preview has a port of its own, because the server shown there expects to be at the top
// of its address. It is behind the same sign-in: the session cookie is sent to every port of
// this host.
const previews = process.env.SANDBOX_PREVIEW_URL
  ? createServer((req, res) => gateway.preview.request(req, res))
  : undefined;
if (previews) {
  const previewPort = Number(process.env.PREVIEW_PORT ?? 3001);
  previews.on('upgrade', (req, socket, head) => gateway.preview.upgrade(req, socket, head));
  previews.listen(previewPort, '0.0.0.0', () => console.log(`preview on ${previewPort}`));
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    previews?.closeAllConnections();
    previews?.close();
    server.closeAllConnections();
    server.close(() => process.exit(0));
  });
}
