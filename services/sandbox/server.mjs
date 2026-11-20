// The sandbox's only job: run shell commands for the agents and report what happened.
// No dependencies; one process per command, each in its own process group.
//
//   POST /exec  { command, timeoutMs?, cwd? }  ->  { stdout, stderr, exitCode, timedOut }
//   GET  /health
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';

const PORT = Number(process.env.SANDBOX_PORT ?? 8070);
const WORKDIR = process.env.SANDBOX_WORKDIR ?? '/work';
const MAX_TIMEOUT_MS = Number(process.env.SANDBOX_MAX_TIMEOUT_MS ?? 600_000);
const MAX_OUTPUT = Number(process.env.SANDBOX_MAX_OUTPUT_BYTES ?? 256 * 1024);
const MAX_BODY = 1024 * 1024;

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
  if (req.method === 'GET' && req.url === '/health') return json(res, 200, { ok: true });
  if (req.method !== 'POST' || req.url !== '/exec') return json(res, 404, { error: 'not found' });
  try {
    const input = JSON.parse(await body(req));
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
