import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConfigProvider, Effect, Layer } from 'effect';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';
import { WebFetch, WorkerSandbox, isInternalAddress } from '../src/index.ts';

const config = (env: Record<string, string> = {}) =>
  Layer.succeed(ConfigProvider.ConfigProvider, ConfigProvider.fromEnvRecord(env));

let server: Server;
let base: string;
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/page') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(
        '<html><head><script>evil()</script></head><body><h1>Title</h1><p>Hello <b>there</b>.</p></body></html>',
      );
    }
    if (req.url === '/hop') return res.writeHead(302, { location: '/page' }).end();
    if (req.url === '/image') return res.writeHead(200, { 'content-type': 'image/png' }).end('x');
    if (req.url === '/exec' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      return req.on('end', () => {
        const { command, timeoutMs } = JSON.parse(body) as { command: string; timeoutMs: number };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify(
            command === 'slow'
              ? { stdout: '', stderr: '', exitCode: 137, timedOut: true }
              : {
                  stdout: `ran ${command} (${timeoutMs})`,
                  stderr: '',
                  exitCode: 0,
                  timedOut: false,
                },
          ),
        );
      });
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());
afterEach(() => void vi.unstubAllGlobals());

describe('isInternalAddress', () => {
  it('flags everything that is not a public address', () => {
    for (const a of [
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.4',
      '192.168.1.1',
      '169.254.169.254',
      '0.250.250.254',
      '::1',
      'fd00::1',
      'fe80::1',
      '::ffff:10.0.0.1',
      'not-an-ip',
    ]) {
      expect(isInternalAddress(a), a).toBe(true);
    }
    for (const a of ['93.184.216.34', '8.8.8.8', '2606:4700::1111', '::ffff:8.8.8.8']) {
      expect(isInternalAddress(a), a).toBe(false);
    }
  });
});

describe('WebFetch', () => {
  const fetchPage = (url: string, env: Record<string, string> = {}) =>
    Effect.runPromise(
      Effect.result(Effect.flatMap(WebFetch, (web) => web.fetch(url))).pipe(
        Effect.provide(WebFetch.layer),
        Effect.provide(config(env)),
      ),
    );

  it('refuses addresses that are not public, by URL and by name', async () => {
    for (const url of [
      `${base}/page`,
      'http://localhost:1/',
      'http://[::1]/',
      'file:///etc/passwd',
    ]) {
      const result = await fetchPage(url);
      expect(result._tag, url).toBe('Failure');
    }
    const result = await fetchPage(`${base}/page`);
    expect(result._tag === 'Failure' && result.failure.reason).toMatch(/not a public address/);
  });

  it('follows redirects and returns HTML as Markdown, without scripts', async () => {
    const result = await fetchPage(`${base}/hop`, { WEB_FETCH_ALLOW_INTERNAL: 'true' });
    if (result._tag !== 'Success') throw new Error(result.failure.reason);
    expect(result.success.url).toBe(`${base}/page`);
    expect(result.success.text).toContain('# Title');
    expect(result.success.text).toContain('Hello **there**.');
    expect(result.success.text).not.toContain('evil');
  });

  it('cuts long pages and refuses binary content', async () => {
    const cut = await fetchPage(`${base}/page`, {
      WEB_FETCH_ALLOW_INTERNAL: 'true',
      WEB_FETCH_MAX_CHARS: '7',
    });
    expect(cut._tag === 'Success' && cut.success).toMatchObject({
      text: '# Title',
      truncated: true,
    });
    const image = await fetchPage(`${base}/image`, { WEB_FETCH_ALLOW_INTERNAL: 'true' });
    expect(image._tag === 'Failure' && image.failure.reason).toMatch(/image\/png/);
  });
});

describe('WorkerSandbox.remote', () => {
  const exec = (url: string, command: string, timeoutMs?: number) =>
    Effect.runPromise(
      Effect.flatMap(WorkerSandbox, (s) => s.exec(command, { timeoutMs })).pipe(
        Effect.provide(WorkerSandbox.remote(url)),
        Effect.provide(config()),
      ),
    );

  it('runs commands through the service and reports timeouts and outages as results', async () => {
    expect(await exec(`${base}/`, 'ls', 5000)).toEqual({
      stdout: 'ran ls (5000)',
      stderr: '',
      exitCode: 0,
    });
    expect((await exec(base, 'ls')).stdout).toBe('ran ls (120000)');
    const slow = await exec(base, 'slow', 1000);
    expect(slow).toMatchObject({ exitCode: 137 });
    expect(slow.stderr).toMatch(/timed out after 1000 ms/);
    const down = await exec('http://127.0.0.1:1', 'ls');
    expect(down.exitCode).toBe(125);
    expect(down.stderr).toMatch(/^sandbox: /);
  });
});
