import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import {
  listFiles,
  readFileUnder,
  removeFileUnder,
  writeFileUnder,
  writtenAt,
} from '../src/files.ts';

const text = (s: string) => new TextEncoder().encode(s);

describe('workspace files', () => {
  it('says when a file was last written, which is what a read of it reports', async () => {
    const root = mkdtempSync(join(tmpdir(), 'chorus-files-'));
    await writeFileUnder(root, 'notes/a.md', text('one'));
    const read = await readFileUnder(root, 'notes/a.md');
    expect(await writtenAt(root, 'notes/a.md')).toBe(Math.round(read!.mtime));
    expect(await writtenAt(root, 'notes/missing.md')).toBeUndefined();
    expect(await writtenAt(root, '../outside')).toBeUndefined();
  });

  it('writes a file with its directories, readable by its owner only, and deletes it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'chorus-files-'));
    const written = await writeFileUnder(root, '/files/keys/token', text('abc'));
    expect(written).toMatchObject({ path: 'files/keys/token', size: 3 });
    expect(readFileSync(join(root, 'files/keys/token'), 'utf8')).toBe('abc');
    expect(statSync(join(root, 'files/keys/token')).mode & 0o777).toBe(0o600);
    expect(await removeFileUnder(root, 'files/keys/token')).toBe(true);
    expect(await removeFileUnder(root, 'files/keys/token')).toBe(false);
  });

  it('refuses paths outside the root, through links, over directories, and in conversations', async () => {
    const root = mkdtempSync(join(tmpdir(), 'chorus-files-'));
    const outside = mkdtempSync(join(tmpdir(), 'chorus-outside-'));
    mkdirSync(join(root, 'notes'));
    symlinkSync(outside, join(root, 'link'));
    writeFileSync(join(outside, 'target'), 'kept');
    symlinkSync(join(outside, 'target'), join(root, 'notes/alias'));
    for (const path of [
      '../escape',
      '',
      'notes',
      'link/file',
      'notes/alias',
      'conversations/abc.jsonl',
    ]) {
      expect(await writeFileUnder(root, path, text('x')), path).toBeUndefined();
    }
    expect(await removeFileUnder(root, 'notes/alias')).toBe(false);
    expect(readFileSync(join(outside, 'target'), 'utf8')).toBe('kept');
  });

  it('lists a directory holding many files closed, and its contents when asked', async () => {
    const root = mkdtempSync(join(tmpdir(), 'chorus-files-'));
    await writeFileUnder(root, 'work/repo/README.md', text('r'));
    for (let i = 0; i < 401; i++)
      await writeFileUnder(root, `work/repo/big/d${i % 3}/f${i}`, text('x'));
    expect((await listFiles(root)).map((f) => f.path)).toEqual([
      'work/repo/big/',
      'work/repo/README.md',
    ]);
    expect(await listFiles(root, 'work/repo/big/')).toHaveLength(401);
  });

  it('lists version control, dependency and cache directories closed, and marks binary files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'chorus-files-'));
    await writeFileUnder(root, 'work/repo/src/a.ts', text('a'));
    await writeFileUnder(root, 'work/repo/.git/HEAD', text('ref'));
    await writeFileUnder(root, 'work/repo/node_modules/x/index.js', text('x'));
    await writeFileUnder(root, 'files/blob', new Uint8Array([1, 0, 2]));
    await writeFileUnder(root, '.pnpm-store/v11/files/00/abc', text('x'));
    expect((await listFiles(root)).map((f) => f.path)).toEqual([
      '.pnpm-store/',
      'files/blob',
      'work/repo/.git/',
      'work/repo/node_modules/',
      'work/repo/src/a.ts',
    ]);
    // A closed directory is listed by name, and directories outside the root are not.
    expect((await listFiles(root, 'work/repo/node_modules/')).map((f) => f.path)).toEqual([
      'work/repo/node_modules/x/index.js',
    ]);
    expect(await listFiles(root, '../')).toEqual([]);
    expect(await readFileUnder(root, 'files/blob')).toMatchObject({ binary: true, content: '' });
    expect(await readFileUnder(root, 'work/repo/src/a.ts')).toMatchObject({
      binary: false,
      content: 'a',
    });
  });
});
