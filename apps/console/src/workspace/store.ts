/**
 * What the workspace shell shares with the tabs and side panels inside it: how to open a tab,
 * and which tab and which session were used last.
 */
import { createContext, useContext, useSyncExternalStore } from 'react';
import type { Pane } from './tabs.ts';

export type Activity = 'sessions' | 'files' | 'agents' | 'monitor';

export type WorkspaceActions = {
  /**
   * Select the tab showing this, adding it first when it is not open. With `beside`, a tab
   * that is not open yet is added next to that tab, to its right, so that both are in view.
   */
  readonly open: (pane: Pane, options?: { readonly beside?: string | undefined }) => void;
  readonly close: (tabId: string) => void;
  /** Put every tab back where a new browser would have it. */
  readonly reset: () => void;
  /**
   * Select the terminal that is open, or open one when none is. A new one starts in `cwd`.
   */
  readonly terminal: (cwd?: string) => void;
  /** Show one of the side panel's lists. */
  readonly show: (activity: Activity) => void;
};

export const WorkspaceContext = createContext<WorkspaceActions | null>(null);

export const useWorkspace = (): WorkspaceActions => {
  const actions = useContext(WorkspaceContext);
  if (!actions) throw new Error('useWorkspace is used outside the workspace shell');
  return actions;
};

export type Focus = {
  /** The selected tab of the tabset used last. */
  readonly tabId: string | undefined;
  /** The session whose tab was used last and is still open. */
  readonly sessionId: string | undefined;
  /** Ids of every open tab. */
  readonly open: ReadonlySet<string>;
};

let focus: Focus = { tabId: undefined, sessionId: undefined, open: new Set() };
const listeners = new Set<() => void>();

export const getFocus = () => focus;

export const setFocus = (next: Focus) => {
  const same =
    next.tabId === focus.tabId &&
    next.sessionId === focus.sessionId &&
    next.open.size === focus.open.size &&
    [...next.open].every((id) => focus.open.has(id));
  if (same) return;
  focus = next;
  for (const listener of listeners) listener();
};

export const useFocus = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, getFocus);
