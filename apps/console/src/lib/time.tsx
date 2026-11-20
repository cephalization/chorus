import { useSyncExternalStore } from 'react';
import { ago, duration } from './format.ts';

/**
 * One clock for the whole page. Components that show relative time subscribe to it themselves,
 * so a tick re-renders a few text nodes and never a page.
 */
const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  timer ??= setInterval(() => {
    now = Date.now();
    for (const l of listeners) l();
  }, 1000);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      clearInterval(timer);
      timer = undefined;
    }
  };
};

/** The current time, updated every second, rounded down to `stepMs`. */
export const useNow = (stepMs = 1000) =>
  useSyncExternalStore(subscribe, () => Math.floor(now / stepMs) * stepMs);

export const Ago = ({ t }: { t: number }) => <>{ago(t, useNow())}</>;

/** How long something has been going on (or took, when `until` is given). */
export const Elapsed = ({ since, until }: { since: number; until?: number | null | undefined }) => {
  const live = useNow();
  return <>{duration((until ?? live) - since)}</>;
};
