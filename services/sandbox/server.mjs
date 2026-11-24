// The sandbox's daemon: runs shell commands for the agents and reports what happened, keeps the
// processes they ask to leave running, and passes one port on to whoever opens the preview.
// No dependencies.
//
//   POST /exec        { command, timeoutMs?, cwd? }  ->  { stdout, stderr, exitCode, timedOut }
//                     One process group per command; whatever it leaves behind is killed.
//   POST /bg/start    { name, command, cwd?, env? }  a process that outlives the command
//   GET  /bg          the processes started that way, running or ended
//   GET  /bg/logs     ?name=&lines=                  the end of one's output
//   POST /bg/stop     { name }
//   GET  /preview     -> { port }                    which local port the preview shows
//   POST /preview     { port | null }
//   GET  /health
//
// A second listener (SANDBOX_PREVIEW_PORT, 8071) forwards every request and WebSocket to the
// previewed port on this machine. The `bgrun` and `preview` commands in the image call this API.
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, statSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';

const PORT = Number(process.env.SANDBOX_PORT ?? 8070);
const WORKDIR = process.env.SANDBOX_WORKDIR ?? '/work';
const MAX_TIMEOUT_MS = Number(process.env.SANDBOX_MAX_TIMEOUT_MS ?? 600_000);
const MAX_OUTPUT = Number(process.env.SANDBOX_MAX_OUTPUT_BYTES ?? 256 * 1024);
const MAX_BODY = 1024 * 1024;
const PREVIEW_PORT = Number(process.env.SANDBOX_PREVIEW_PORT ?? 8071);
const BG_DIR = process.env.SANDBOX_BG_DIR ?? join(WORKDIR, 'scratch', '.bg');

/** Keep the first bytes of a stream and count the rest, so a chatty command cannot fill memory. */
const collector = () => {
  const chunks = [];
  let size = 0;
  let dropped = 0;
  return {
    push(chunk) {
      const room = MAX_OUTPUT - size;
      if (room <= 0) return void (dropped += chunk.length);
      const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
      chunks.push(kept);
      size += kept.length;
      dropped += chunk.length - kept.length;
    },
    text() {
      const text = Buffer.concat(chunks).toString('utf8');
      return dropped ? `${text}\n… (${dropped} more bytes not shown)` : text;
    },
  };
};

const run = ({ command, timeoutMs, cwd }, onChild) =>
  new Promise((resolve) => {
    const stdout = collector();
    const stderr = collector();
    const child = spawn('bash', ['-c', command], {
      cwd: cwd ?? WORKDIR,
      detached: true, // its own process group, so everything it started dies with it
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    onChild(child);
    let timedOut = false;
    const kill = () => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    };
    const timer = setTimeout(
      () => {
        timedOut = true;
        kill();
      },
      Math.min(Math.max(1, timeoutMs ?? 120_000), MAX_TIMEOUT_MS),
    );
    child.stdout.on('data', (c) => stdout.push(c));
    child.stderr.on('data', (c) => stderr.push(c));
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ stdout: '', stderr: String(error), exitCode: 127, timedOut: false });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      kill(); // background jobs the command left behind
      resolve({
        stdout: stdout.text(),
        stderr: stderr.text(),
        exitCode: code ?? (signal ? 137 : 1),
        timedOut,
      });
    });
  });

/** Processes the agents asked to keep running, by name. Ended ones stay listed until replaced. */
const background = new Map();

const describe = (p) => ({
  name: p.name,
  pid: p.pid,
  command: p.command,
  cwd: p.cwd,
  log: p.log,
  startedAt: p.startedAt,
  running: p.exit === undefined,
  ...(p.exit === undefined ? {} : { exit: p.exit, endedAt: p.endedAt }),
});

const startBackground = ({ name, command, cwd, env }) => {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/.test(name)) {
    return { status: 400, body: { error: 'name: letters, digits, dot, dash, underscore' } };
  }
  if (typeof command !== 'string' || !command.trim()) {
    return { status: 400, body: { error: 'command is required' } };
  }
  if (background.get(name)?.exit === undefined && background.has(name)) {
    return { status: 409, body: { error: `${name} is already running; stop it first` } };
  }
  mkdirSync(BG_DIR, { recursive: true });
  const log = join(BG_DIR, `${name}.log`);
  const out = openSync(log, 'w');
  const child = spawn('bash', ['-c', command], {
    cwd: typeof cwd === 'string' ? cwd : WORKDIR,
    env: env && typeof env === 'object' ? { ...process.env, ...env } : process.env,
    detached: true,
    stdio: ['ignore', out, out],
  });
  closeSync(out);
  const entry = { name, pid: child.pid, command, cwd: cwd ?? WORKDIR, log, startedAt: Date.now() };
  background.set(name, entry);
  const ended = (exit) => {
    if (entry.exit !== undefined) return;
    entry.exit = exit;
    entry.endedAt = Date.now();
  };
  child.on('error', (error) => ended(String(error)));
  child.on('close', (code, signal) => ended(signal ?? code ?? 1));
  return { status: 200, body: describe(entry) };
};

const stopBackground = (name) => {
  const entry = background.get(name);
  if (!entry) return { status: 404, body: { error: `nothing called ${name}` } };
  if (entry.exit === undefined) {
    const signal = (s) => {
      try {
        process.kill(-entry.pid, s);
      } catch {
        // Already gone.
      }
    };
    signal('SIGTERM');
    setTimeout(() => entry.exit === undefined && signal('SIGKILL'), 3000).unref();
  }
  return { status: 200, body: describe(entry) };
};

/** The last `lines` lines of a process's output, reading at most the last 256 KB of its log. */
const tail = (name, lines) => {
  const entry = background.get(name);
  if (!entry) return { status: 404, body: { error: `nothing called ${name}` } };
  let text = '';
  try {
    const size = statSync(entry.log).size;
    const all = readFileSync(entry.log);
    text = all.subarray(Math.max(0, size - MAX_OUTPUT)).toString('utf8');
  } catch {
    // No output yet.
  }
  const kept = text.split('\n').slice(-Math.min(Math.max(1, lines || 40), 2000));
  return { status: 200, body: { ...describe(entry), output: kept.join('\n') } };
};

/** The local port the preview listener forwards to; undefined when nothing is previewed. */
let previewPort;

const nothingPreviewed =
  'Nothing is being previewed. The worker shows a local server here with `preview <port>`.';

const preview = createServer((req, res) => {
  if (!previewPort)
    return res.writeHead(503, { 'content-type': 'text/plain' }).end(nothingPreviewed);
  const upstream = request(
    {
      host: '127.0.0.1',
      port: previewPort,
      path: req.url,
      method: req.method,
      // Development servers often refuse a Host they were not started with.
      headers: { ...req.headers, host: `localhost:${previewPort}` },
    },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    },
  );
  upstream.on('error', (error) => {
    if (res.headersSent) return res.destroy();
    res
      .writeHead(502, { 'content-type': 'text/plain' })
      .end(`Nothing answered on port ${previewPort} (${error.code ?? error.message}).`);
  });
  req.pipe(upstream);
});
preview.on('upgrade', (req, socket, head) => {
  if (!previewPort) return socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
  const upstream = connect(previewPort, '127.0.0.1', () => {
    const headers = { ...req.headers, host: `localhost:${previewPort}` };
    upstream.write(
      `${req.method} ${req.url} HTTP/1.1\r\n` +
        Object.entries(headers)
          .flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((one) => `${k}: ${one}\r\n`))
          .join('') +
        '\r\n',
    );
    if (head.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});
preview.listen(PREVIEW_PORT, '0.0.0.0', () => console.log(`preview listening on ${PREVIEW_PORT}`));

const body = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) reject(new Error('request too large'));
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

const json = (res, status, value) => {
  if (res.writableEnded) return;
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
};

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://sandbox');
  const route = `${req.method} ${url.pathname}`;
  if (route === 'GET /health') return json(res, 200, { ok: true });
  if (route === 'GET /bg') return json(res, 200, [...background.values()].map(describe));
  if (route === 'GET /preview') return json(res, 200, { port: previewPort ?? null });
  if (route === 'GET /bg/logs') {
    const answer = tail(url.searchParams.get('name') ?? '', Number(url.searchParams.get('lines')));
    return json(res, answer.status, answer.body);
  }
  if (req.method !== 'POST') return json(res, 404, { error: 'not found' });
  try {
    const input = JSON.parse((await body(req)) || '{}');
    if (url.pathname === '/bg/start' || url.pathname === '/bg/stop') {
      const answer =
        url.pathname === '/bg/start' ? startBackground(input) : stopBackground(input.name);
      return json(res, answer.status, answer.body);
    }
    if (url.pathname === '/preview') {
      const port = input.port === null ? undefined : Number(input.port);
      if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) {
        return json(res, 400, { error: 'port: a number from 1 to 65535, or null' });
      }
      if (port === PORT || port === PREVIEW_PORT) {
        return json(res, 400, { error: 'that port is the sandbox itself' });
      }
      previewPort = port;
      return json(res, 200, { port: previewPort ?? null });
    }
    if (url.pathname !== '/exec') return json(res, 404, { error: 'not found' });
    if (typeof input.command !== 'string') return json(res, 400, { error: 'command is required' });
    let child;
    // The caller gave up (its turn was interrupted): stop the work too.
    res.on('close', () => {
      if (!res.writableEnded && child?.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // Already gone.
        }
      }
    });
    json(res, 200, await run(input, (c) => (child = c)));
  } catch (error) {
    json(res, 400, { error: String(error) });
  }
}).listen(PORT, '0.0.0.0', () => console.log(`sandbox listening on ${PORT}`));

for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0));
