import { open, readdir, realpath, stat } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';

export type FileInfo = { readonly path: string; readonly size: number; readonly mtime: number };

const MAX_FILES = 5_000;
const MAX_BYTES = 512 * 1024;

/** Every file under `root`, as paths relative to it. */
export const listFiles = async (root: string): Promise<FileInfo[]> => {
  const out: FileInfo[] = [];
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (out.length >= MAX_FILES) return;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) {
        const info = await stat(full).catch(() => undefined);
        if (info) {
          out.push({
            path: relative(root, full).split(sep).join('/'),
            size: info.size,
            mtime: info.mtimeMs,
          });
        }
      }
    }
  };
  await walk(root);
  return out.sort((a, b) => a.path.localeCompare(b.path));
};

/** A fingerprint of the tree that changes when any file is added, removed, or written. */
export const fingerprint = (files: ReadonlyArray<FileInfo>) =>
  files.map((f) => `${f.path}:${f.size}:${Math.round(f.mtime)}`).join('|');

export type FileContent = FileInfo & { readonly content: string; readonly truncated: boolean };

/**
 * Read one file under `root`. Returns undefined for anything that is not a regular file inside
 * the root once symlinks are resolved: the path comes from a browser.
 */
export const readFileUnder = async (
  root: string,
  path: string,
): Promise<FileContent | undefined> => {
  try {
    const base = await realpath(root);
    const full = await realpath(resolve(base, path));
    if (full !== base && !full.startsWith(base + sep)) return undefined;
    const info = await stat(full);
    if (!info.isFile()) return undefined;
    const handle = await open(full, 'r');
    try {
      const buffer = Buffer.alloc(Math.min(info.size, MAX_BYTES));
      await handle.read(buffer, 0, buffer.length, 0);
      return {
        path: relative(base, full).split(sep).join('/'),
        size: info.size,
        mtime: info.mtimeMs,
        content: buffer.toString('utf8'),
        truncated: info.size > MAX_BYTES,
      };
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
};
