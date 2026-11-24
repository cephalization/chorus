import { lstat, mkdir, open, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';

export type FileInfo = {
  /** Relative to the root. A directory that was not listed ends with a slash. */
  readonly path: string;
  readonly size: number;
  readonly mtime: number;
  /** A directory whose contents were left out; list it by name to see them. */
  readonly collapsed?: true;
};

const MAX_FILES = 5_000;
const MAX_BYTES = 512 * 1024;

/**
 * Directories that tools fill with thousands of files nobody reads: version control data,
 * installed dependencies, caches and build output. A listing shows each as one closed entry.
 */
const COLLAPSED = new Set([
  '.git',
  'node_modules',
  '.pnpm-store',
  '.pnpm',
  '.npm',
  '.cache',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.next',
  '.turbo',
  '.vite',
  'dist',
  'build',
  'target',
  'coverage',
]);

/**
 * Every file under `root`, as paths relative to it. The `COLLAPSED` directories are listed as
 * themselves, not walked. `under` lists one directory of the root instead, which is how the
 * contents of a collapsed directory are read, one level of collapsing at a time.
 */
export const listFiles = async (root: string, under = ''): Promise<FileInfo[]> => {
  const base = await realpath(root).catch(() => root);
  const start = await realpath(resolve(base, under.replace(/^\/+/, ''))).catch(() => undefined);
  if (!start || (start !== base && !start.startsWith(base + sep))) return [];
  const out: FileInfo[] = [];
  const at = (full: string) => relative(base, full).split(sep).join('/');
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (out.length >= MAX_FILES) return;
      const full = join(dir, entry.name);
      if (entry.isDirectory() && !COLLAPSED.has(entry.name)) {
        await walk(full);
        continue;
      }
      if (!entry.isDirectory() && !entry.isFile()) continue;
      const info = await stat(full).catch(() => undefined);
      if (!info) continue;
      out.push(
        entry.isDirectory()
          ? { path: `${at(full)}/`, size: 0, mtime: info.mtimeMs, collapsed: true }
          : { path: at(full), size: info.size, mtime: info.mtimeMs },
      );
    }
  };
  await walk(start);
  return out.sort((a, b) => a.path.localeCompare(b.path));
};

/** A fingerprint of the tree that changes when any file is added, removed, or written. */
export const fingerprint = (files: ReadonlyArray<FileInfo>) =>
  files.map((f) => `${f.path}:${f.size}:${Math.round(f.mtime)}`).join('|');

export type FileContent = FileInfo & {
  readonly content: string;
  readonly truncated: boolean;
  /** Not text: `content` is empty. */
  readonly binary: boolean;
};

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
      const binary = buffer.subarray(0, 8192).includes(0);
      return {
        path: relative(base, full).split(sep).join('/'),
        size: info.size,
        mtime: info.mtimeMs,
        content: binary ? '' : buffer.toString('utf8'),
        truncated: info.size > MAX_BYTES,
        binary,
      };
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
};

/** Image types a browser may be given to draw in place. SVG is left out: it can carry script. */
const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

/**
 * Where one file under `root` is on disk, for sending its bytes as they are. `image` is its
 * media type when it is an image a browser can draw. Undefined under the same conditions as
 * {@link readFileUnder}.
 */
export const locateFileUnder = async (
  root: string,
  path: string,
): Promise<{ full: string; size: number; name: string; image: string | undefined } | undefined> => {
  try {
    const base = await realpath(root);
    const full = await realpath(resolve(base, path.replace(/^\/+/, '')));
    if (!full.startsWith(base + sep)) return undefined;
    const info = await stat(full);
    if (!info.isFile()) return undefined;
    const name = full.split(sep).pop() ?? 'file';
    return {
      full,
      size: info.size,
      name,
      image: IMAGE_TYPES[name.split('.').pop()?.toLowerCase() ?? ''],
    };
  } catch {
    return undefined;
  }
};

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** Directories under the root that only the runtime writes. */
const RESERVED = new Set(['conversations']);

/**
 * Where a browser-supplied path lands under `root`, or undefined when it may not be written:
 * outside the root (directly or through a symlink), the root itself, or a reserved directory.
 */
const writable = async (root: string, path: string): Promise<string | undefined> => {
  const base = await realpath(root);
  const full = resolve(base, path.replace(/^\/+/, ''));
  if (!full.startsWith(base + sep)) return undefined;
  const parts = relative(base, full).split(sep);
  if (RESERVED.has(parts[0]!) || parts.some((part) => part.length > 255)) return undefined;
  // The deepest directory that exists must still be inside the root once links are resolved.
  let dir = dirname(full);
  while (!(await stat(dir).catch(() => undefined))) dir = dirname(dir);
  const real = await realpath(dir);
  if (real !== base && !real.startsWith(base + sep)) return undefined;
  // A link at the path itself would be written through; a directory cannot be replaced.
  const existing = await lstat(full).catch(() => undefined);
  if (existing && !existing.isFile()) return undefined;
  return full;
};

/**
 * Write one file under `root`, creating its directories. The file is readable by its owner
 * only, which is what a key or a token needs; the agents run as that owner.
 */
export const writeFileUnder = async (
  root: string,
  path: string,
  content: Uint8Array,
): Promise<FileInfo | undefined> => {
  try {
    const full = await writable(root, path);
    if (!full) return undefined;
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content, { mode: 0o600 });
    const info = await stat(full);
    return {
      path: relative(await realpath(root), full)
        .split(sep)
        .join('/'),
      size: info.size,
      mtime: info.mtimeMs,
    };
  } catch {
    return undefined;
  }
};

/** Delete one file under `root`. False when there was nothing that may be deleted. */
export const removeFileUnder = async (root: string, path: string): Promise<boolean> => {
  try {
    const full = await writable(root, path);
    if (!full || !(await lstat(full).catch(() => undefined))) return false;
    await rm(full);
    return true;
  } catch {
    return false;
  }
};
