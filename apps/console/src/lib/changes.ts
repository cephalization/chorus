/**
 * What a session's worker has changed in its git checkout, through the runtime's API. The
 * list is fetched again whenever the runtime reports that something in the workspace changed.
 */
import { useEffect, useState } from 'react';
import { useRuntime } from '@/zero/hooks';
import { at } from './base.ts';

export type ChangedFile = {
  path: string;
  status: 'added' | 'deleted' | 'modified' | 'renamed' | 'untracked';
  /** For a renamed file, what it was called. */
  from?: string;
};

export type Changes = {
  /** The checkout, as the sandbox sees it. */
  dir: string;
  /** Where the file API has the checkout's files; null when it cannot reach them. */
  root: string | null;
  branch: string | null;
  /** The commit the changes are counted from, and the branch that commit is on. */
  base: string | null;
  against: string | null;
  files: ChangedFile[];
  /** How many changed files were left out of a very long list. */
  more?: number;
};

export type BaseFile = { content: string | null; binary: boolean; truncated: boolean };

const answer = async <A>(res: Response): Promise<A> => {
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `the runtime answered ${res.status}`);
  }
  return (await res.json()) as A;
};

/** One file as it was at the commit the changes are counted from. */
export const readBase = (sessionId: string, base: string, path: string) =>
  fetch(
    at(
      `/api/changes/file?session=${encodeURIComponent(sessionId)}&base=${base}&path=${encodeURIComponent(path)}`,
    ),
  ).then(answer<BaseFile>);

/** Record in the session that a person saved a file of its checkout, and tell its worker. */
export const noteEdited = (sessionId: string, path: string) =>
  fetch(at('/api/changes/edited'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, path }),
  }).then(answer<{ ok: true }>);

/** The session's changed files; `error` says why there are none to show. */
export const useChanges = (sessionId: string) => {
  const version = useRuntime()?.fsVersion ?? 0;
  const [changes, setChanges] = useState<Changes>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let stale = false;
    fetch(at(`/api/changes?session=${encodeURIComponent(sessionId)}`))
      .then(answer<Changes>)
      .then(
        (next) => {
          if (stale) return;
          setChanges(next);
          setError(undefined);
        },
        (e: unknown) => !stale && setError(e instanceof Error ? e.message : String(e)),
      );
    return () => {
      stale = true;
    };
  }, [sessionId, version]);
  return { changes, error, version };
};

/** A remark on some lines of a changed file, kept in this browser until it is sent. */
export type Comment = {
  id: string;
  path: string;
  /** Which side of the diff the lines are on: what was there before, or what is there now. */
  side: 'deletions' | 'additions';
  start: number;
  end: number;
  text: string;
  /** The first of the lines, so the remark still reads when the file has moved on. */
  quote: string;
};

const key = (sessionId: string) => `chorus-comments:${sessionId}`;

export const loadComments = (sessionId: string): Comment[] => {
  try {
    const found = JSON.parse(localStorage.getItem(key(sessionId)) ?? '[]') as unknown;
    return Array.isArray(found) ? (found as Comment[]) : [];
  } catch {
    return [];
  }
};

export const storeComments = (sessionId: string, comments: ReadonlyArray<Comment>) => {
  try {
    if (comments.length) localStorage.setItem(key(sessionId), JSON.stringify(comments));
    else localStorage.removeItem(key(sessionId));
  } catch {
    // Kept for this visit only.
  }
};

/** A typed line can be this long; a longer review is cut down to fit. */
const MAX_LINE = 1900;

const where = (c: Comment) =>
  `${c.path} ${c.start === c.end ? `line ${c.start}` : `lines ${c.start}-${c.end}`}${c.side === 'deletions' ? ' (before the change)' : ''}`;

/**
 * The comments as one typed line for the session, addressed to the agent by name. Quoted
 * lines are left out when the whole would not fit, and then the last comments are.
 */
export const reviewLine = (
  agent: string,
  branch: string | null,
  comments: ReadonlyArray<Comment>,
) => {
  const head = `${agent}, ${comments.length === 1 ? 'a comment' : `${comments.length} comments`} on the changes${branch ? ` on ${branch}` : ''}, for the worker:`;
  const write = (quoted: boolean, count: number) =>
    [
      head,
      ...comments
        .slice(0, count)
        .map(
          (c, i) =>
            `${i + 1}. ${where(c)}${quoted && c.quote ? `, at "${c.quote}"` : ''}: ${c.text}`,
        ),
      ...(count < comments.length ? [`(${comments.length - count} more did not fit.)`] : []),
    ].join('\n');
  for (const quoted of [true, false]) {
    const text = write(quoted, comments.length);
    if (text.length <= MAX_LINE) return text;
  }
  let count = comments.length;
  while (count > 1 && write(false, count).length > MAX_LINE) count--;
  return write(false, count).slice(0, MAX_LINE);
};
