import { ZeroProvider } from '@rocicorp/zero/react';
import type { ReactNode } from 'react';
import { BASE } from '@/lib/base';
import { schema } from './schema.ts';

/**
 * One sync connection for the whole console: a WebSocket to the sync server, reached through
 * this origin at /zero. Rows are kept in the browser, so a reload paints from the local copy
 * and then catches up.
 */
/**
 * The sync client refuses a server address with more than one path segment, so under a base
 * path (/chorus) it cannot be told `/chorus/zero`. It is given `/zero`, and the sockets it opens
 * to this origin's `/zero/…` are opened at `/chorus/zero/…` instead.
 */
if (BASE) {
  const Native = window.WebSocket;
  window.WebSocket = class extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      const target = new URL(url, location.href);
      if (target.host === location.host && target.pathname.startsWith('/zero/')) {
        target.pathname = `${BASE}${target.pathname}`;
      }
      super(target, protocols);
    }
  };
}

export const SyncProvider = ({ children }: { children: ReactNode }) => (
  <ZeroProvider cacheURL={`${location.origin}/zero`} schema={schema} kvStore="idb">
    {children}
  </ZeroProvider>
);
