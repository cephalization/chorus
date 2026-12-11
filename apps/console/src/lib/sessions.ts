/** Changes to sessions that go through the runtime's API: archiving, moving lines, accounts. */
import { at } from './base.ts';

const call = async <A>(path: string, method: string, body: unknown, what: string): Promise<A> => {
  const res = await fetch(at(path), {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const answer = (await res.json().catch(() => ({}))) as A & { error?: string };
  if (!res.ok) throw new Error(answer.error ?? `${what} (HTTP ${res.status}).`);
  return answer;
};

/** Stop listing a session as open, or list it again. Nothing is deleted. */
export const setArchived = (sessionId: string, archived: boolean) =>
  call<{ archived: boolean }>(
    '/api/session-archive',
    'PUT',
    { sessionId, archived },
    'Could not change the session',
  );

/**
 * Move lines out of one session into another. `ts` are the times of the lines; `to` is a
 * session's id, or a title for a new session.
 */
export const moveLines = (
  from: string,
  to: { readonly sessionId: string } | { readonly title: string },
  ts: ReadonlyArray<number>,
) =>
  call<{ to: string; moved: number }>(
    '/api/lines-move',
    'POST',
    { from, ...to, ts },
    'Could not move the lines',
  );

/** Accept an offer to move to the session the talk belongs to. Answers with where to go. */
export const acceptMove = (sessionId: string, promptId: string) =>
  call<{ to: string }>('/api/move-accept', 'POST', { sessionId, promptId }, 'Could not move');

/**
 * Allow your own accounts (your integrations connection and your secrets) for work anyone
 * asks for in a session, or stop allowing them.
 */
export const setAccounts = (sessionId: string, allowed: boolean) =>
  call<{ allowed: boolean }>(
    '/api/session-accounts',
    'PUT',
    { sessionId, allowed },
    'Could not change whose accounts work here may use',
  );
