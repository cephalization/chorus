import { ZeroProvider } from '@rocicorp/zero/react';
import type { ReactNode } from 'react';
import { schema } from './schema.ts';

/**
 * One sync connection for the whole console: a WebSocket to the sync server, reached through
 * this origin at /zero. Rows are kept in the browser, so a reload paints from the local copy
 * and then catches up.
 */
export const SyncProvider = ({ children }: { children: ReactNode }) => (
  <ZeroProvider cacheURL={`${location.origin}/zero`} schema={schema} kvStore="idb">
    {children}
  </ZeroProvider>
);
