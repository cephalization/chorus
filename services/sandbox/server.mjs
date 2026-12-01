// The sandbox's daemon: runs shell commands for the agents and reports what happened, keeps the
// processes they ask to leave running, and passes one port on to whoever opens the preview.
// One dependency, `ws`, for the terminals' sockets.
//
//   POST /exec        { command, timeoutMs?, cwd?, env?, where? }  ->  { stdout, stderr, exitCode, timedOut }
//                     One process group per command; whatever it leaves behind is killed.
//                     With `where`, the answer also has `checkout`: the git checkout the
//                     command's shell was in when it ended ({ dir, branch, origin }), if any.
//   POST /changes     { dir }  ->  { dir, branch, base, against, files }   what the checkout at
//                     `dir` has that its default branch does not, committed or not
//   POST /changes/file { dir, base, path }  ->  { content, binary, truncated }   the file as it
//                     was at `base`; content is null when it was not there
//   POST /bg/start    { name, command, cwd?, env? }  a process that outlives the command
//   GET  /bg          the processes started that way, running or ended
//   GET  /bg/logs     ?name=&lines=                  the end of one's output
//   POST /bg/stop     { name }
//   GET  /preview     -> { previews }                which local port each conversation shows
//   POST /preview     { session, port | null }
//   GET  /terminals   the terminals people have open
//   POST /terminals/kill { id }
//   WS   /terminal    ?id=&cols=&rows=&cwd=          a shell on a pseudo-terminal, for a person:
//                     binary frames are what is typed and shown, text frames are JSON
//                     ({type:"resize",cols,rows} in, {type:"exit",code} out). A terminal keeps
//                     running with nobody attached, and replays its recent output to whoever
//                     attaches.
//   GET  /health
//
// A second listener (SANDBOX_PREVIEW_PORT, 8071) forwards every request and WebSocket to the
// port previewed for the conversation named in the request's `x-chorus-preview` header. The `bgrun` and `preview` commands in the image call this API.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';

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

/** Run git with these arguments in `dir`; its output, or undefined when it failed. */
const git = (dir, args, maxBuffer = 4 * 1024 * 1024, encoding = 'utf8') =>
  new Promise((resolve) => {
    execFile(
      'git',
      ['-C', dir, ...args],
      { timeout: 15_000, maxBuffer, encoding, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } },
      (error, stdout) => resolve(error ? undefined : stdout),
    );
  });

/** The git checkout a directory is in: its top directory, branch and origin. */
const checkoutAt = async (dir) => {
  const top = (await git(dir, ['rev-parse', '--show-toplevel']))?.trim();
  if (!top) return undefined;
  const branch = (await git(top, ['symbolic-ref', '--short', '-q', 'HEAD']))?.trim();
  const origin = (await git(top, ['remote', 'get-url', 'origin']))?.trim();
  return { dir: top, branch: branch || null, origin: origin || null };
};

/** A directory a person's request named, if it is one inside the workspace. */
const workspaceDir = (dir) => {
  try {
    const root = realpathSync(WORKDIR);
    const real = realpathSync(String(dir));
    return (real === root || real.startsWith(`${root}/`)) && statSync(real).isDirectory()
      ? real
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The commit a checkout's changes are counted from: where its branch left the repository's
 * default branch. `against` names that branch.
 */
const baseOf = async (dir) => {
  const head = (
    await git(dir, ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD'])
  )?.trim();
  for (const against of [head, 'origin/main', 'origin/master', 'main', 'master']) {
    if (!against) continue;
    const base = (await git(dir, ['merge-base', 'HEAD', against]))?.trim();
    if (base) return { base, against };
  }
  return undefined;
};

const STATUS = { A: 'added', D: 'deleted', M: 'modified', R: 'renamed', T: 'modified' };
const MAX_CHANGED = 2000;

/** Every file the checkout has changed since its base, and files git does not know yet. */
const changes = async (dir) => {
  const checkout = await checkoutAt(dir);
  if (!checkout) return undefined;
  const found = await baseOf(checkout.dir);
  if (!found) return { ...checkout, base: null, against: null, files: [] };
  const files = [];
  // -z: NUL between fields, and a rename is three of them (status, from, to).
  const diff = (await git(checkout.dir, ['diff', '--name-status', '-z', '-M', found.base])) ?? '';
  const fields = diff.split('\0');
  for (let i = 0; i < fields.length - 1;) {
    const code = fields[i++];
    const status = STATUS[code[0]];
    if (code[0] === 'R' || code[0] === 'C') {
      const from = fields[i++];
      const path = fields[i++];
      files.push(code[0] === 'R' ? { path, status: 'renamed', from } : { path, status: 'added' });
    } else {
      const path = fields[i++];
      if (status && path) files.push({ path, status });
    }
  }
  const untracked =
    (await git(checkout.dir, ['ls-files', '--others', '--exclude-standard', '-z'])) ?? '';
  for (const path of untracked.split('\0')) if (path) files.push({ path, status: 'untracked' });
  return {
    ...checkout,
    base: found.base,
    against: found.against,
    files: files.slice(0, MAX_CHANGED),
    ...(files.length > MAX_CHANGED ? { more: files.length - MAX_CHANGED } : {}),
  };
};

const MAX_SHOWN = 512 * 1024;

/** One file as it was at a commit. `content` is null when the commit does not have it. */
const fileAt = async (dir, base, path) => {
  if (!/^[0-9a-f]{7,64}$/.test(String(base))) return undefined;
  if (typeof path !== 'string' || !path || path.includes('\0') || path.startsWith('-')) {
    return undefined;
  }
  const bytes = await git(dir, ['show', `${base}:${path}`], 32 * 1024 * 1024, 'buffer');
  if (!bytes) return { content: null, binary: false, truncated: false };
  const binary = bytes.subarray(0, 8192).includes(0);
  return {
    content: binary ? '' : bytes.subarray(0, MAX_SHOWN).toString('utf8'),
    binary,
    truncated: bytes.length > MAX_SHOWN,
  };
};

const run = ({ command, timeoutMs, cwd, env, where }, onChild) =>
  new Promise((resolve) => {
    const stdout = collector();
    const stderr = collector();
    // Each command is a new shell, so the directory it ended in is written down as it exits.
    // A command that sets its own EXIT trap replaces this one, and then nothing is reported.
    const whereFile = where ? join(tmpdir(), `where-${randomUUID()}`) : undefined;
    const script = whereFile
      ? `trap 'pwd -P > ${whereFile} 2>/dev/null' EXIT; ${command}`
      : command;
    const child = spawn('bash', ['-c', script], {
      cwd: cwd ?? WORKDIR,
      // Variables for this one command (the secrets it named), over the service's own.
      ...(env && typeof env === 'object' ? { env: { ...process.env, ...env } } : {}),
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
    child.on('close', async (code, signal) => {
      clearTimeout(timer);
      kill(); // background jobs the command left behind
      let checkout;
      if (whereFile) {
        try {
          const ended = readFileSync(whereFile, 'utf8').trim();
          rmSync(whereFile, { force: true });
          checkout = ended ? await checkoutAt(ended) : undefined;
        } catch {
          // The shell was killed before it could say, or the command replaced the trap.
        }
      }
      resolve({
        stdout: stdout.text(),
        stderr: stderr.text(),
        exitCode: code ?? (signal ? 137 : 1),
        timedOut,
        ...(checkout ? { checkout } : {}),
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

/**
 * What is being previewed: for each conversation, the local port its worker is showing. The
 * console says which conversation a request is for in the `x-chorus-preview` header; a request
 * without one is answered when there is exactly one preview.
 */
const previews = new Map();

const previewPortFor = (req) => {
  const asked = req.headers['x-chorus-preview'];
  if (typeof asked === 'string' && asked) return previews.get(asked);
  return previews.size === 1 ? [...previews.values()][0] : undefined;
};

const nothingPreviewed =
  'Nothing is being previewed here. A worker shows a server it is running with its preview tool; open it from the Preview button of that session.';

const preview = createServer((req, res) => {
  const port = previewPortFor(req);
  if (!port) return res.writeHead(503, { 'content-type': 'text/plain' }).end(nothingPreviewed);
  const { 'x-chorus-preview': _for, ...passed } = req.headers;
  const upstream = request(
    {
      host: '127.0.0.1',
      port,
      path: req.url,
      method: req.method,
      // Development servers often refuse a Host they were not started with.
      headers: { ...passed, host: `localhost:${port}` },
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
      .end(`Nothing answered on port ${port} (${error.code ?? error.message}).`);
  });
  req.pipe(upstream);
});
preview.on('upgrade', (req, socket, head) => {
  const port = previewPortFor(req);
  if (!port) return socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
  const upstream = connect(port, '127.0.0.1', () => {
    const { 'x-chorus-preview': _for, ...passed } = req.headers;
    const headers = { ...passed, host: `localhost:${port}` };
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

/** Terminals people have open, by id. Each is a shell on a pseudo-terminal (pty-bridge.py). */
const terminals = new Map();
const TERMINAL_REPLAY = 256 * 1024;

const describeTerminal = (t) => ({
  id: t.id,
  cwd: t.cwd,
  startedAt: t.startedAt,
  attached: t.sockets.size,
});

const startTerminal = (id, cols, rows, cwd) => {
  const child = spawn('python3', ['/opt/sandbox/pty-bridge.py', cwd, String(cols), String(rows)], {
    cwd: WORKDIR,
    stdio: ['pipe', 'pipe', 'inherit', 'pipe'],
  });
  const terminal = {
    id,
    cwd,
    child,
    startedAt: Date.now(),
    sockets: new Set(),
    recent: [],
    size: 0,
  };
  terminals.set(id, terminal);
  child.stdout.on('data', (chunk) => {
    // What a late or returning browser is shown: the last part of the output.
    terminal.recent.push(chunk);
    terminal.size += chunk.length;
    while (terminal.size > TERMINAL_REPLAY && terminal.recent.length > 1) {
      terminal.size -= terminal.recent.shift().length;
    }
    for (const ws of terminal.sockets) ws.send(chunk, { binary: true });
  });
  const ended = (code) => {
    if (terminals.get(id) !== terminal) return;
    terminals.delete(id);
    for (const ws of terminal.sockets) {
      ws.send(JSON.stringify({ type: 'exit', code }));
      ws.close(1000, 'the shell ended');
    }
  };
  child.on('error', () => ended(127));
  child.on('close', (code) => ended(code ?? 1));
  child.stdin.on('error', () => {});
  child.stdio[3].on('error', () => {});
  return terminal;
};

const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

const attachTerminal = (ws, url) => {
  const id = url.searchParams.get('id') ?? '';
  const number = (name, fallback, max) => {
    const n = Number(url.searchParams.get(name));
    return Number.isInteger(n) && n > 0 && n <= max ? n : fallback;
  };
  const cols = number('cols', 100, 500);
  const rows = number('rows', 30, 300);
  // A working directory is only taken from the address when it is inside the workspace.
  const asked = url.searchParams.get('cwd') ?? '';
  const cwd = /^\/(work|data\/work)(\/[A-Za-z0-9._-]+)*$/.test(asked) ? asked : WORKDIR;
  const terminal = terminals.get(id) ?? startTerminal(id, cols, rows, cwd);
  const resize = (c, r) => terminal.child.stdio[3].write(`${c} ${r}\n`);
  for (const chunk of terminal.recent) ws.send(chunk, { binary: true });
  terminal.sockets.add(ws);
  resize(cols, rows);
  ws.on('message', (data, isBinary) => {
    if (isBinary) return void terminal.child.stdin.write(data);
    try {
      const message = JSON.parse(data.toString('utf8'));
      if (message.type === 'resize') {
        const c = Number(message.cols);
        const r = Number(message.rows);
        if (Number.isInteger(c) && Number.isInteger(r) && c > 0 && r > 0 && c <= 500 && r <= 300) {
          resize(c, r);
        }
      }
    } catch {
      // Not a control message.
    }
  });
  ws.on('close', () => terminal.sockets.delete(ws));
  ws.on('error', () => ws.terminate());
};

const killTerminal = (id) => {
  const terminal = terminals.get(id);
  if (!terminal) return { status: 404, body: { error: 'no such terminal' } };
  terminal.child.kill('SIGTERM');
  setTimeout(() => terminals.get(id) === terminal && terminal.child.kill('SIGKILL'), 2000).unref();
  return { status: 200, body: { ok: true } };
};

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

const api = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://sandbox');
  const route = `${req.method} ${url.pathname}`;
  if (route === 'GET /health') return json(res, 200, { ok: true });
  if (route === 'GET /terminals') {
    return json(res, 200, [...terminals.values()].map(describeTerminal));
  }
  if (route === 'GET /bg') return json(res, 200, [...background.values()].map(describe));
  if (route === 'GET /preview') return json(res, 200, { previews: Object.fromEntries(previews) });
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
    if (url.pathname === '/terminals/kill') {
      const answer = killTerminal(String(input.id ?? ''));
      return json(res, answer.status, answer.body);
    }
    if (url.pathname === '/preview') {
      const session = typeof input.session === 'string' ? input.session : '';
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(session)) {
        return json(res, 400, { error: 'session: the id of the conversation the preview is for' });
      }
      const port = input.port === null ? undefined : Number(input.port);
      if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) {
        return json(res, 400, { error: 'port: a number from 1 to 65535, or null' });
      }
      if (port === PORT || port === PREVIEW_PORT) {
        return json(res, 400, { error: 'that port is the sandbox itself' });
      }
      if (port === undefined) previews.delete(session);
      else previews.set(session, port);
      return json(res, 200, { previews: Object.fromEntries(previews) });
    }
    if (url.pathname === '/changes' || url.pathname === '/changes/file') {
      const dir = workspaceDir(input.dir);
      if (!dir) return json(res, 404, { error: 'no such directory in the workspace' });
      const answer =
        url.pathname === '/changes'
          ? await changes(dir)
          : await fileAt(dir, input.base, input.path);
      return answer
        ? json(res, 200, answer)
        : json(res, 404, { error: 'not a git checkout, or not a file in it' });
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
});
api.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://sandbox');
  if (
    url.pathname !== '/terminal' ||
    !/^[A-Za-z0-9_-]{1,40}$/.test(url.searchParams.get('id') ?? '')
  ) {
    return socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
  }
  sockets.handleUpgrade(req, socket, head, (ws) => attachTerminal(ws, url));
});
api.listen(PORT, '0.0.0.0', () => console.log(`sandbox listening on ${PORT}`));

for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0));
