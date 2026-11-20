import { reduce, type OpsEvent, type OpsState } from '@teno/ops/state';
import { useEffect, useState, useSyncExternalStore } from 'react';

export type Connection = 'connecting' | 'live' | 'down';

/**
 * The console's copy of the server's state: a snapshot on connect, then the same events folded
 * with the same reducer. The state object is mutated in place; `version` is what changes.
 */
type Snapshot = {
  readonly state: OpsState | null;
  readonly connection: Connection;
  readonly version: number;
};

let current: Snapshot = { state: null, connection: 'connecting', version: 0 };
const listeners = new Set<() => void>();
let scheduled = false;

const commit = (patch: Partial<Snapshot>) => {
  current = { ...current, ...patch, version: current.version + 1 };
  if (scheduled) return;
  scheduled = true;
  // At most one render per frame, however fast tokens stream in.
  requestAnimationFrame(() => {
    scheduled = false;
    for (const listener of listeners) listener();
  });
};

let source: EventSource | undefined;
const connect = () => {
  if (source) return;
  source = new EventSource('/api/events');
  source.addEventListener('snapshot', (e) => {
    commit({ state: JSON.parse((e as MessageEvent<string>).data) as OpsState, connection: 'live' });
  });
  source.addEventListener('event', (e) => {
    if (!current.state) return;
    reduce(current.state, JSON.parse((e as MessageEvent<string>).data) as OpsEvent);
    commit({});
  });
  // EventSource reconnects by itself, and every reconnect starts with a fresh snapshot.
  source.onerror = () => commit({ connection: 'down' });
};

const subscribe = (listener: () => void) => {
  connect();
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useOps = () => useSyncExternalStore(subscribe, () => current);

/** A clock that ticks once a second, for durations and "ago" labels. */
export const useNow = () => {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
};

/** Hash routing: `#/sessions/abc` → ['sessions', 'abc']. */
export const useRoute = () => {
  const read = () =>
    location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return route;
};

export const href = (...parts: string[]) => `#/${parts.map(encodeURIComponent).join('/')}`;

export const useTheme = () => {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  const toggle = () => {
    const next = !dark;
    document.documentElement.classList.toggle('dark', next);
    try {
      localStorage.setItem('teno-theme', next ? 'dark' : 'light');
    } catch {
      // Private mode: the choice just doesn't persist.
    }
    setDark(next);
  };
  return { dark, toggle };
};

export const getJson = async <A>(url: string): Promise<A> => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return (await res.json()) as A;
};
