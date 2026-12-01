import type { ConversationEvent } from '@chorus/conversations';
import { describe, expect, it } from 'vite-plus/test';
import { checkoutOf, isSessionCheckout, workspacePath } from '../src/changes.ts';

const started: ConversationEvent = { type: 'session_started', t: 1, host: 'web', roomId: 'r' };

describe('a session and its checkout', () => {
  it('takes the latest checkout recorded for the conversation', () => {
    expect(checkoutOf([started])).toBeUndefined();
    expect(
      checkoutOf([
        started,
        { type: 'checkout', t: 2, dir: '/data/work/repos/app', branch: 'main' },
        { type: 'checkout', t: 3, dir: '/data/work/repos/app-fix', branch: 'fix-login' },
      ]),
    ).toEqual({ dir: '/data/work/repos/app-fix', branch: 'fix-login' });
  });

  it('counts only checkouts of the repository a session is about', () => {
    const about: ConversationEvent[] = [started, { type: 'repo', t: 2, repo: 'acme/app' }];
    const at = (origin: string | null) => ({ dir: '/data/work/repos/x', branch: 'b', origin });
    expect(isSessionCheckout(about, at('git@github.com:Acme/App.git'))).toBe(true);
    expect(isSessionCheckout(about, at('https://github.com/acme/other'))).toBe(false);
    expect(isSessionCheckout(about, at(null))).toBe(false);
    // A session about no repository takes whichever checkout was used last.
    expect(isSessionCheckout([started], at('https://github.com/acme/other'))).toBe(true);
    expect(isSessionCheckout([started], at(null))).toBe(true);
  });

  it('names a sandbox directory the way the file API does, inside the workspace only', () => {
    expect(workspacePath('/data/work/repos/app')).toBe('work/repos/app');
    expect(workspacePath('/work/repos/app/')).toBe('work/repos/app');
    expect(workspacePath('/notes')).toBe('notes');
    expect(workspacePath('/etc')).toBeUndefined();
    expect(workspacePath('/data/work/../conversations')).toBeUndefined();
    expect(workspacePath('/data/conversations')).toBeUndefined();
    expect(workspacePath('/srv/chorus/work/repos/app', '/srv/chorus')).toBe('work/repos/app');
  });
});
