/**
 * What this browser has seen of each session, so that the sessions list can mark the ones with
 * something new. Kept in the browser: it is a convenience for one person, not shared state.
 */
import { useSyncExternalStore } from 'react';
import type { Session } from '@/zero/schema';

const KEY = 'chorus-seen';
const listeners = new Set<() => void>();
let seen: Record<string, string> | undefined;

const load = () => {
  if (seen) return seen;
  try {
    seen = (JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string>) ?? {};
  } catch {
    seen = {};
  }
  return seen;
};

/** What changes when a session has something new to read: a reply, or its work moving on. */
export const stamp = (session: Pick<Session, 'said' | 'work'>) =>
  `${session.said}:${session.work?.id ?? ''}:${session.work?.state ?? ''}`;

export const markSeen = (session: Pick<Session, 'id' | 'said' | 'work'>) => {
  const all = load();
  const now = stamp(session);
  if (all[session.id] === now) return;
  seen = { ...all, [session.id]: now };
  try {
    localStorage.setItem(KEY, JSON.stringify(seen));
  } catch {
    // Storage is blocked: the marks last for this page.
  }
  for (const listener of listeners) listener();
};

/** What this browser has seen, by session. It changes when a session is marked seen. */
export const useSeen = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, load);

/** Whether a session has something that was not shown yet, going by what `useSeen` returned. */
export const unreadIn = (
  all: Readonly<Record<string, string>>,
  session: Pick<Session, 'id' | 'said' | 'work'>,
) => {
  const before = all[session.id];
  // A session never opened here is new only once something has happened in it.
  return before === undefined ? stamp(session) !== '0::' : before !== stamp(session);
};

/** Whether a session has something this browser has not shown yet. */
export const useUnread = (session: Pick<Session, 'id' | 'said' | 'work'>) =>
  unreadIn(useSeen(), session);
