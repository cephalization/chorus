// Spike: can two agents (two Bash shells) share one just-bash filesystem, backed by a real dir?
import { mkdtempSync, readFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bash, InMemoryFs, ReadWriteFs } from 'just-bash';

const mem = new InMemoryFs();
const speaker = new Bash({ fs: mem, cwd: '/' });
const worker = new Bash({ fs: mem, cwd: '/' });
await worker.exec('mkdir -p /notes && echo "berlin wall fell 1989" > /notes/facts.md');
console.log(
  'memory, speaker reads worker note:',
  (await speaker.exec('cat /notes/facts.md')).stdout.trim(),
);

const home = mkdtempSync(join(tmpdir(), 'chorus-fs-'));
mkdirSync(join(home, 'conversations'));
const disk = new ReadWriteFs({ root: home });
const a = new Bash({ fs: disk, cwd: '/' });
const b = new Bash({ fs: disk, cwd: '/' });
// The runtime (outside the sandbox) appends a transcript line with plain node fs.
appendFileSync(
  join(home, 'conversations', 's1.jsonl'),
  '{"type":"utterance","speaker":"Sam","text":"hi"}\n',
);
console.log(
  'disk, agent sees runtime write:',
  (await a.exec('tail -n 1 /conversations/s1.jsonl | jq -r .text')).stdout.trim(),
);
await b.exec('mkdir -p /notes && echo research > /notes/n.md');
console.log(
  'disk, a sees b:',
  (await a.exec('cat /notes/n.md')).stdout.trim(),
  '| on host:',
  readFileSync(join(home, 'notes/n.md'), 'utf8').trim(),
);
// Finding (just-bash 3.6.1): concurrent exec() calls that write through ReadWriteFs never
// settle, from two shells or one. Sequential calls are fine, so Sandbox.justBash serializes.
for (let i = 0; i < 20; i++) await (i % 2 ? a : b).exec(`echo line-${i} >> /notes/log.txt`);
console.log(
  'alternating appends kept:',
  (await a.exec('wc -l < /notes/log.txt')).stdout.trim(),
  'of 20',
);
const esc = await a.exec('cat /../../etc/hosts; ls /etc 2>&1 | head -3; echo exit=$?');
console.log('escape attempt:', JSON.stringify((esc.stdout + esc.stderr).slice(0, 160)));
const t = Date.now();
for (let i = 0; i < 20; i++) await a.exec('grep -c utterance /conversations/s1.jsonl');
console.log('exec latency avg ms:', (Date.now() - t) / 20);
