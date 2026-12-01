/**
 * What a session's worker has changed in its git checkout, for the console: which checkout a
 * session's work is in, the files it has changed there since the branch left the default
 * branch, and each file as it was before. The git commands run in the sandbox, which has the
 * repositories and git; this process only has their files.
 */
import { parseRepo, repoOf, type ConversationEvent } from '@chorus/conversations';
import type { ApiRoutes } from '@chorus/core';
import type { Checkout } from './sandbox.ts';

/** The checkout a conversation's worker is using now: its latest `checkout` event. */
export const checkoutOf = (events: ReadonlyArray<ConversationEvent>) => {
  const last = events.findLast((e) => e.type === 'checkout');
  return last?.type === 'checkout' ? { dir: last.dir, branch: last.branch } : undefined;
};

/**
 * Whether a checkout a worker's command ended in is where this conversation's work is. A
 * session about a repository only counts checkouts of that repository: a look into another
 * one, for reference, does not move it. A session about none counts whichever was used last.
 */
export const isSessionCheckout = (
  events: ReadonlyArray<ConversationEvent>,
  checkout: Checkout,
): boolean => {
  const repo = repoOf(events);
  if (!repo) return true;
  const origin = checkout.origin ? parseRepo(checkout.origin) : undefined;
  return origin?.toLowerCase() === repo.toLowerCase();
};

/**
 * A directory of the sandbox as a path under the workspace directory, which is how the file
 * API names it: `/data/work/repos/x` and `/work/repos/x` are both `work/repos/x`, and so is
 * that directory under `home` when the workspace is somewhere else. Undefined for a directory
 * outside the three places the workspace keeps files.
 */
export const workspacePath = (dir: string, home = '/data'): string | undefined => {
  const base = home.replace(/\/+$/, '');
  const inside = (dir.startsWith(`${base}/`) ? dir.slice(base.length) : dir)
    .replace(/^\/data(?=\/)/, '')
    .replace(/^\/+|\/+$/g, '');
  const parts = inside.split('/');
  if (!['work', 'notes', 'files'].includes(parts[0] ?? '')) return undefined;
  return parts.some((part) => part === '..' || part === '.' || part === '') ? undefined : inside;
};

export type ChangedFile = {
  readonly path: string;
  readonly status: 'added' | 'deleted' | 'modified' | 'renamed' | 'untracked';
  /** For a renamed file, what it was called. */
  readonly from?: string;
};

type Deps = {
  /** The workspace directory, with links resolved. */
  readonly home: () => Promise<string>;
  /** The sandbox service's address; without one there is no git to ask. */
  readonly sandboxUrl: string | undefined;
  readonly read: (sessionId: string) => Promise<ReadonlyArray<ConversationEvent>>;
  readonly append: (sessionId: string, event: ConversationEvent) => Promise<void>;
  /** Removes the values of secrets from text before it is shown. */
  readonly scrub: (text: string) => string;
  /** Tell the worker at work in a conversation something, if there is one. */
  readonly tell: (sessionId: string, line: string) => void;
};

const SESSION = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * Adds to the runtime's API:
 *
 *   GET  /api/changes?session=            the session's checkout, its branch, and the files changed
 *   GET  /api/changes/file?session=&base=&path=   one file as it was at the base commit
 *   POST /api/changes/edited { sessionId, path }  a person saved a file of the checkout: it is
 *                                         noted in the conversation and the worker is told
 */
export const addChangesRoutes = (routes: ApiRoutes['Service'], deps: Deps) => {
  const sandbox = async (path: string, body: unknown) => {
    const res = await fetch(`${deps.sandboxUrl!.replace(/\/$/, '')}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    return { ok: res.ok, body: (await res.json()) as Record<string, unknown> };
  };
  /** The checkout of the session a request names, or the answer that says why there is none. */
  const located = async (sessionId: string) => {
    if (!deps.sandboxUrl) {
      return { status: 404, body: { error: 'this deployment has no sandbox' } } as const;
    }
    if (!SESSION.test(sessionId)) {
      return { status: 404, body: { error: 'no such session' } } as const;
    }
    const checkout = checkoutOf(await deps.read(sessionId).catch(() => []));
    if (!checkout) {
      return {
        status: 404,
        body: { error: 'no worker has used a git checkout for this session yet' },
      } as const;
    }
    return checkout;
  };

  routes.add('/api/changes', async (request) => {
    if (request.method !== 'GET') return { status: 405, body: { error: 'method not allowed' } };
    const checkout = await located(request.url.searchParams.get('session') ?? '');
    if ('status' in checkout) return checkout;
    const answer = await sandbox('/changes', { dir: checkout.dir });
    if (!answer.ok) return { status: 404, body: answer.body };
    const dir = typeof answer.body.dir === 'string' ? answer.body.dir : checkout.dir;
    // `root` is where the file API has the checkout's files, for reading and saving them.
    const root = workspacePath(dir, await deps.home()) ?? null;
    return { status: 200, body: { ...answer.body, dir, root } };
  });

  routes.add('/api/changes/file', async (request) => {
    if (request.method !== 'GET') return { status: 405, body: { error: 'method not allowed' } };
    const checkout = await located(request.url.searchParams.get('session') ?? '');
    if ('status' in checkout) return checkout;
    const answer = await sandbox('/changes/file', {
      dir: checkout.dir,
      base: request.url.searchParams.get('base') ?? '',
      path: request.url.searchParams.get('path') ?? '',
    });
    if (!answer.ok) return { status: 404, body: answer.body };
    const content = answer.body.content;
    return {
      status: 200,
      body: { ...answer.body, content: typeof content === 'string' ? deps.scrub(content) : null },
    };
  });

  routes.add('/api/changes/edited', async (request) => {
    if (request.method !== 'POST') return { status: 405, body: { error: 'method not allowed' } };
    const body = (await request.json()) as { sessionId?: unknown; path?: unknown };
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : '';
    const path = typeof body.path === 'string' ? body.path.slice(0, 400) : '';
    const checkout = await located(sessionId);
    if ('status' in checkout) return checkout;
    if (!path || path.includes('\0')) return { status: 400, body: { error: 'no file named' } };
    const by = decodeURIComponent(request.header('x-chorus-user-name') ?? '') || 'Someone';
    await deps.append(sessionId, { type: 'edited', t: Date.now(), path, by });
    deps.tell(
      sessionId,
      `${by} edited ${path} in your checkout (${checkout.dir}) from the console and saved it. Read the file again before you change it, and keep their edit.`,
    );
    return { status: 200, body: { ok: true } };
  });
};
