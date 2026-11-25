import { ApiRoutes } from '@chorus/core';
import { Effect, Layer, Option } from 'effect';
import { Inbox, type ConversationEvent } from './inbox.ts';

/**
 * A GitHub repository as `owner/name`, from that form or from an address of the repository
 * (https, ssh, with or without `.git`). Undefined when the text is neither.
 */
export const parseRepo = (input: string): string | undefined => {
  const text = input
    .trim()
    .replace(/^(?:https?:\/\/|ssh:\/\/git@|git@)?(?:www\.)?github\.com[/:]/i, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');
  const [owner, name, ...rest] = text.split('/');
  if (!owner || !name) return undefined;
  // An address may go on into the repository (/tree/main, /pull/3); the first two parts name it.
  if (rest.length > 0 && text === input.trim()) return undefined;
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) return undefined;
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(name) || name === '.' || name === '..') return undefined;
  return `${owner}/${name}`;
};

/** The repository a conversation is about now: its latest `repo` event. */
export const repoOf = (events: ReadonlyArray<ConversationEvent>): string | undefined => {
  const last = events.findLast((e) => e.type === 'repo');
  return last?.type === 'repo' ? (last.repo ?? undefined) : undefined;
};

/**
 * Adds `PUT /api/session-repo` to the runtime's API: body `{ sessionId, repo }`, where `repo` is
 * `owner/name` or a GitHub address, and an empty one removes it. The choice is one more event in
 * the conversation, so it works for a session of any host, live or ended.
 */
export const SessionRepoRoute = Layer.effectDiscard(
  Effect.gen(function* () {
    const inbox = yield* Inbox;
    const routes = yield* Effect.serviceOption(ApiRoutes);
    if (Option.isNone(routes)) return;
    routes.value.add('/api/session-repo', async (request) => {
      if (request.method !== 'PUT') return { status: 405, body: { error: 'method not allowed' } };
      const body = (await request.json()) as { sessionId?: unknown; repo?: unknown };
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
      const asked = typeof body.repo === 'string' ? body.repo.trim() : '';
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(sessionId)) {
        return { status: 400, body: { error: 'no such session' } };
      }
      const repo = asked ? parseRepo(asked) : null;
      if (repo === undefined) {
        return { status: 400, body: { error: 'write the repository as owner/name' } };
      }
      const name = request.header('x-chorus-user-name');
      return Effect.runPromise(
        Effect.gen(function* () {
          const events = yield* inbox.read(sessionId);
          if (events.length === 0) return { status: 404, body: { error: 'no such session' } };
          if ((repoOf(events) ?? null) !== repo) {
            yield* inbox.append(sessionId, {
              type: 'repo',
              t: Date.now(),
              repo,
              ...(name ? { by: decodeURIComponent(name) } : {}),
            });
          }
          return { status: 200, body: { repo } };
        }).pipe(
          Effect.catch(() => Effect.succeed({ status: 404, body: { error: 'no such session' } })),
        ),
      );
    });
  }),
);
