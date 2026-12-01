/**
 * The workspace files, through the runtime's file API. The listing is fetched again whenever
 * the runtime reports that something under its home changed.
 */
import { useEffect, useState } from 'react';
import { useRuntime } from '@/zero/hooks';
import { at } from './base.ts';

/** A `collapsed` entry is a directory whose contents were not listed; its path ends in a slash. */
export type FileInfo = { path: string; size: number; mtime: number; collapsed?: true };
export type FileContent = FileInfo & { content: string; truncated: boolean; binary: boolean };

/** Where files a person adds go unless they say otherwise; agents see it as /files. */
export const UPLOAD_FOLDER = 'files';

/** The runtime did not write a file because it looks like a credential (`reason` says what kind). */
export class LooksLikeCredential extends Error {
  readonly reason: string;
  constructor(message: string, reason: string) {
    super(message);
    this.reason = reason;
  }
}

/** The runtime did not write a file because it was written again after the editor read it. */
export class ChangedOnDisk extends Error {}

/**
 * Whether a file belongs to a repository's checkout. Those are changed from a session's
 * Changes tab, which knows the checkout and branch its worker is using; the Files tab shows
 * every checkout there is and cannot say which one a session's work is in.
 */
export const inRepository = (path: string) => /^work\/repos\/[^/]+\//.test(path);

const answer = async <A>(res: Response): Promise<A> => {
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      credential?: string;
      changed?: boolean;
    };
    const message = body.error ?? `the file API answered ${res.status}`;
    if (body.changed) throw new ChangedOnDisk(message);
    throw body.credential ? new LooksLikeCredential(message, body.credential) : new Error(message);
  }
  return (await res.json()) as A;
};

const url = (path: string) => at(`/api/file?path=${encodeURIComponent(path)}`);

/** The file's own bytes: what an `<img>` or a download link points at. */
export const rawUrl = (path: string) => at(`/api/file/raw?path=${encodeURIComponent(path)}`);

/** How the console shows a file that is not text, by its name; undefined when it cannot. */
export const mediaKind = (path: string): 'image' | 'audio' | 'video' | undefined =>
  /\.(png|jpe?g|gif|webp|avif)$/i.test(path)
    ? 'image'
    : /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|weba)$/i.test(path)
      ? 'audio'
      : /\.(mp4|m4v|webm|mov)$/i.test(path)
        ? 'video'
        : undefined;

/** Whether the console draws this file as a picture. */
export const isImage = (path: string) => mediaKind(path) === 'image';

export const readFile = (path: string) => fetch(url(path)).then(answer<FileContent>);

/**
 * Write a file. One under `files/` that looks like a credential is refused with
 * `LooksLikeCredential` unless `anyway` is set: the person is offered the secrets first.
 */
export const putFile = (path: string, content: Blob | string, anyway = false) =>
  fetch(`${url(path)}${anyway ? '&anyway=1' : ''}`, { method: 'PUT', body: content }).then(
    answer<FileInfo>,
  );

/**
 * Save an edited file. `since` is the write time the editor read it at: when the file was
 * written again after that, nothing is saved and `ChangedOnDisk` is thrown.
 */
export const saveFile = (path: string, content: string, since: number) =>
  fetch(`${url(path)}&since=${Math.round(since)}`, { method: 'PUT', body: content }).then(
    answer<FileInfo>,
  );

export const deleteFile = (path: string) =>
  fetch(url(path), { method: 'DELETE' }).then(answer<{ ok: true }>);

/** What is inside a directory that the listing shows closed. */
export const listUnder = (directory: string) =>
  fetch(at(`/api/files?under=${encodeURIComponent(directory)}`)).then(answer<FileInfo[]>);

/** `folder/name` with the slashes a person may or may not have typed. */
export const joinPath = (folder: string, name: string) =>
  [...folder.split('/'), ...name.split('/')].filter(Boolean).join('/');

/** Every file in the workspace, and a number that changes when any of them does. */
export const useFiles = () => {
  const runtime = useRuntime();
  const version = runtime?.fsVersion ?? 0;
  const [files, setFiles] = useState<FileInfo[]>();
  useEffect(() => {
    let stale = false;
    fetch(at('/api/files'))
      .then(answer<FileInfo[]>)
      .then((next) => !stale && setFiles(next))
      .catch(() => !stale && setFiles((current) => current ?? []));
    return () => {
      stale = true;
    };
  }, [version]);
  return { files, version, home: runtime?.home };
};

/**
 * Which directories to show open so that the tree starts at about `budget` rows however many
 * files there are. Directories are opened level by level, top first, and one whose children
 * would not fit stays closed: a cloned repository shows as one row until someone opens it.
 * The directories leading to `keep` are always open.
 */
export const expandedWithin = (paths: ReadonlyArray<string>, budget = 60, keep?: string) => {
  const children = new Map<string, Set<string>>();
  const directories = new Set<string>();
  for (const path of paths) {
    // A path ending in a slash is a directory listed without its contents.
    const listedClosed = path.endsWith('/');
    const parts = path.replace(/\/$/, '').split('/');
    for (let i = 0; i < parts.length; i++) {
      const parent = parts.slice(0, i).join('/');
      const child = parts.slice(0, i + 1).join('/');
      if (i < parts.length - 1 || listedClosed) directories.add(child);
      let set = children.get(parent);
      if (!set) children.set(parent, (set = new Set()));
      set.add(child);
    }
  }
  const open = new Set<string>();
  let rows = children.get('')?.size ?? 0;
  let level = [...(children.get('') ?? [])].filter((p) => directories.has(p));
  while (level.length) {
    const next: string[] = [];
    for (const directory of level) {
      const inside = children.get(directory) ?? new Set<string>();
      if (!inside.size || rows + inside.size > budget) continue;
      rows += inside.size;
      open.add(directory);
      for (const child of inside) if (directories.has(child)) next.push(child);
    }
    level = next;
  }
  const parts = keep?.split('/') ?? [];
  for (let i = 1; i < parts.length; i++) open.add(parts.slice(0, i).join('/'));
  return [...open];
};
