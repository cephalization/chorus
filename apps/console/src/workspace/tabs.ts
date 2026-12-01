/**
 * What a tab of the workspace can show. A tab's id is derived from this, so opening the same
 * thing twice selects the tab that is already there.
 */
import {
  Activity,
  Bot,
  FileText,
  Info,
  LayoutDashboard,
  ListFilter,
  MessagesSquare,
  FileDiff,
  MonitorPlay,
  Server,
  Settings,
  SquareTerminal,
  type LucideIcon,
} from 'lucide-react';
import { MAIN_SESSION_ID } from '@chorus/host-web/protocol';
import type { TabNode, WorkspaceModelInput } from 'react-resizable-panels';

export type Pane =
  | { readonly kind: 'session'; readonly id: string }
  /** Without an id it shows whichever session was used last. */
  | { readonly kind: 'details'; readonly id?: string }
  | { readonly kind: 'agents' }
  | { readonly kind: 'agent'; readonly name: string }
  | { readonly kind: 'file'; readonly path: string }
  /** The server a worker is showing for a session, drawn in a frame. */
  | { readonly kind: 'preview'; readonly id: string }
  /** What a session's worker has changed in its git checkout. */
  | { readonly kind: 'changes'; readonly id: string }
  /** A shell in the sandbox. `cwd` is where it starts, the first time it is opened. */
  | { readonly kind: 'terminal'; readonly id: string; readonly cwd?: string | undefined }
  | { readonly kind: 'overview' | 'activity' | 'classifier' | 'system' | 'settings' };

export type Kind = Pane['kind'];

export const ICONS: Record<Kind, LucideIcon> = {
  session: MessagesSquare,
  details: Info,
  agents: Bot,
  agent: Bot,
  file: FileText,
  preview: MonitorPlay,
  changes: FileDiff,
  terminal: SquareTerminal,
  overview: LayoutDashboard,
  activity: Activity,
  classifier: ListFilter,
  system: Server,
  settings: Settings,
};

const TITLES: Record<Kind, string> = {
  session: 'Session',
  details: 'Details',
  agents: 'Agents',
  agent: 'Agent',
  file: 'File',
  preview: 'Preview',
  changes: 'Changes',
  terminal: 'Terminal',
  overview: 'Overview',
  activity: 'Activity',
  classifier: 'Classifier',
  system: 'System',
  settings: 'Settings',
};

export const tabId = (pane: Pane): string => {
  switch (pane.kind) {
    case 'session':
      return `session:${pane.id}`;
    case 'details':
      return pane.id ? `details:${pane.id}` : 'details';
    case 'agent':
      return `agent:${pane.name}`;
    case 'file':
      return `file:${pane.path}`;
    case 'preview':
      return `preview:${pane.id}`;
    case 'changes':
      return `changes:${pane.id}`;
    case 'terminal':
      return `terminal:${pane.id}`;
    default:
      return pane.kind;
  }
};

/** The title a tab has before its data arrives; tabs of live things draw their own. */
const titleOf = (pane: Pane): string => {
  switch (pane.kind) {
    case 'agent':
      return pane.name;
    case 'file':
      return pane.path.split('/').at(-1) ?? pane.path;
    case 'terminal':
      // Named for where it started, so that several terminals can be told apart.
      return pane.cwd ? `Terminal: ${pane.cwd.split('/').at(-1)}` : 'Terminal';
    default:
      return TITLES[pane.kind];
  }
};

export const tabOf = (pane: Pane): TabNode<Pane> => ({
  id: tabId(pane),
  title: titleOf(pane),
  data: pane,
});

/** The address that opens this tab when the console is loaded at it. */
export const pathOf = (pane: Pane): string => {
  switch (pane.kind) {
    case 'session':
      return `/sessions/${encodeURIComponent(pane.id)}`;
    case 'agent':
      return `/agents/${encodeURIComponent(pane.name)}`;
    case 'file':
      return `/files/${pane.path.split('/').map(encodeURIComponent).join('/')}`;
    case 'terminal':
      return `/terminals/${encodeURIComponent(pane.id)}`;
    case 'preview':
      return `/sessions/${encodeURIComponent(pane.id)}/preview`;
    case 'changes':
      return `/sessions/${encodeURIComponent(pane.id)}/changes`;
    case 'overview':
      return '/';
    case 'details':
      return pane.id ? `/sessions/${encodeURIComponent(pane.id)}/details` : '/details';
    default:
      return `/${pane.kind}`;
  }
};

export const paneOfPath = (pathname: string): Pane | undefined => {
  const [section, ...rest] = pathname
    .split('/')
    .filter(Boolean)
    .map((part) => decodeURIComponent(part));
  const first = rest[0];
  switch (section) {
    case undefined:
      return { kind: 'overview' };
    case 'sessions':
      if (!first) return undefined;
      return rest[1] === 'details'
        ? { kind: 'details', id: first }
        : rest[1] === 'preview'
          ? { kind: 'preview', id: first }
          : rest[1] === 'changes'
            ? { kind: 'changes', id: first }
            : { kind: 'session', id: first };
    case 'agents':
      return first ? { kind: 'agent', name: first } : { kind: 'agents' };
    case 'files':
      return first ? { kind: 'file', path: rest.join('/') } : undefined;
    case 'terminals':
      return first && /^[A-Za-z0-9_-]{1,40}$/.test(first)
        ? { kind: 'terminal', id: first }
        : undefined;
    case 'details':
    case 'activity':
    case 'classifier':
    case 'system':
    case 'settings':
      return { kind: section };
    default:
      return undefined;
  }
};

/** The tabset new tabs go to unless a tab of the same kind is open somewhere else. */
export const MAIN = 'main';

/** The opened things in the middle, activity under them, agents and details on the right. */
export const WIDE: WorkspaceModelInput<Pane> = {
  version: 1,
  root: {
    type: 'split',
    orientation: 'horizontal',
    children: [
      {
        type: 'split',
        orientation: 'vertical',
        children: [
          {
            type: 'tabset',
            id: MAIN,
            keepWhenEmpty: true,
            size: 72,
            tabs: [tabOf({ kind: 'session', id: MAIN_SESSION_ID }), tabOf({ kind: 'overview' })],
          },
          {
            type: 'tabset',
            collapsible: true,
            size: 28,
            tabs: [tabOf({ kind: 'activity' })],
          },
        ],
      },
      {
        type: 'split',
        orientation: 'vertical',
        size: '400px',
        children: [
          { type: 'tabset', collapsible: true, size: 62, tabs: [tabOf({ kind: 'agents' })] },
          { type: 'tabset', collapsible: true, size: 38, tabs: [tabOf({ kind: 'details' })] },
        ],
      },
    ],
  },
};

/** One set of tabs, for a window too narrow to split: a phone, or a folding phone open. */
export const NARROW: WorkspaceModelInput<Pane> = {
  version: 1,
  root: {
    type: 'tabset',
    id: MAIN,
    keepWhenEmpty: true,
    // Only the main room: the rest is one tap away in the panels, and a strip of tabs nobody
    // asked for is the first thing in the way on a phone.
    tabs: [tabOf({ kind: 'session', id: MAIN_SESSION_ID })],
  },
};
