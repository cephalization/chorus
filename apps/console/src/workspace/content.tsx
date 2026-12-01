/** What each kind of tab draws: its label in the tab strip and its content. */
import { MAIN_ROOM_NAME, MAIN_SESSION_ID } from '@chorus/host-web/protocol';
import { useQuery } from '@rocicorp/zero/react';
import { House, TriangleAlert } from 'lucide-react';
import { Component, Suspense, lazy, type ReactNode } from 'react';
import type { TabNode } from 'react-resizable-panels';
import { Blank } from '@/components/blank';
import { Dot } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { unreadIn, useSeen } from '@/lib/seen';
import { DetailsPane, SessionPane, sessionTitle } from '@/panes/session';
import { queries } from '@/zero/queries';
import { useWorkspace } from './store.ts';
import { ICONS, type Pane } from './tabs.ts';

// A session is what people land in, so it is part of the first load. Every other kind of tab
// loads the first time one is shown: on a phone that is most of the code, and the charts.
const AgentsPane = lazy(() =>
  import('@/components/agents-pane').then((m) => ({ default: m.AgentsPane })),
);
const ActivityPane = lazy(() =>
  import('@/panes/activity').then((m) => ({ default: m.ActivityPane })),
);
const AgentPane = lazy(() => import('@/panes/agent').then((m) => ({ default: m.AgentPane })));
const Classifier = lazy(() =>
  import('@/panes/classifier').then((m) => ({ default: m.Classifier })),
);
const Overview = lazy(() => import('@/panes/overview').then((m) => ({ default: m.Overview })));
const PreviewPane = lazy(() => import('@/panes/preview').then((m) => ({ default: m.PreviewPane })));
const ChangesPane = lazy(() => import('@/panes/changes').then((m) => ({ default: m.ChangesPane })));
const Settings = lazy(() => import('@/panes/settings').then((m) => ({ default: m.Settings })));
const System = lazy(() => import('@/panes/system').then((m) => ({ default: m.System })));

// The viewer brings a syntax highlighter; it loads when a file is first opened.
const FileViewer = lazy(() =>
  import('@/components/files').then((m) => ({ default: m.FileViewer })),
);

// The terminal brings its engine as WebAssembly; it loads when a terminal is first opened.
const TerminalPane = lazy(() =>
  import('@/panes/terminal').then((m) => ({ default: m.TerminalPane })),
);
const name = 'truncate';

const SessionLabel = ({ id, fallback }: { id: string; fallback: string }) => {
  const [session] = useQuery(queries.sessions.byId({ id }));
  const Icon = ICONS.session;
  // The same marks as the sessions list: at work, or something not shown here yet.
  const seen = useSeen();
  const unread = session ? unreadIn(seen, session) : false;
  // The main room has its own mark, the same one as in the sessions list.
  if (id === MAIN_SESSION_ID) {
    return (
      <>
        <House className="text-primary size-3.5 shrink-0" />
        <span className={name}>{MAIN_ROOM_NAME}</span>
      </>
    );
  }
  return (
    <>
      {session?.work?.state === 'working' ? (
        <Dot tone="info" pulse />
      ) : session && unread ? (
        <Dot tone="warn" />
      ) : session && Object.keys(session.callers).length > 0 ? (
        <Dot tone="live" pulse />
      ) : (
        <Icon className="size-3.5 shrink-0" />
      )}
      <span className={name}>{session ? sessionTitle(session) : fallback}</span>
    </>
  );
};

const AgentLabel = ({ agent }: { agent: string }) => {
  const [agents] = useQuery(queries.agents());
  const busy = agents.some((a) => a.name === agent && a.status !== 'idle');
  const Icon = ICONS.agent;
  return (
    <>
      {busy ? <Dot tone="info" pulse /> : <Icon className="size-3.5 shrink-0" />}
      <span className={`${name} capitalize`}>{agent}</span>
    </>
  );
};

const DetailsLabel = ({ id }: { id: string }) => {
  const [session] = useQuery(queries.sessions.byId({ id }));
  const Icon = ICONS.details;
  return (
    <>
      <Icon className="size-3.5 shrink-0" />
      <span className={name}>{session ? `Details: ${sessionTitle(session)}` : 'Details'}</span>
    </>
  );
};

export const TabLabel = ({ tab }: { tab: TabNode<Pane> }) => {
  const pane = tab.data;
  if (pane.kind === 'session') return <SessionLabel id={pane.id} fallback={tab.title ?? ''} />;
  if (pane.kind === 'agent') return <AgentLabel agent={pane.name} />;
  if (pane.kind === 'details' && pane.id) return <DetailsLabel id={pane.id} />;
  const Icon = ICONS[pane.kind];
  return (
    <>
      <Icon className="size-3.5 shrink-0" />
      <span className={name}>{tab.title ?? tab.id}</span>
    </>
  );
};

/** A tab that throws shows the error in its own space; the other tabs carry on. */
class Guard extends Component<{ children: ReactNode }, { error: string | undefined }> {
  override state: { error: string | undefined } = { error: undefined };
  static getDerivedStateFromError(error: unknown) {
    return {
      error: error instanceof Error ? error.message : 'It threw something that is not an error.',
    };
  }
  override render() {
    const { error } = this.state;
    if (error === undefined) return this.props.children;
    return (
      <Blank icon={TriangleAlert} title="This tab hit an error" className="h-full">
        {error}
        <Button
          variant="outline"
          size="sm"
          className="mt-4"
          onClick={() => this.setState({ error: undefined })}
        >
          Try again
        </Button>
      </Blank>
    );
  }
}

const Loading = () => (
  <div className="flex h-full items-center justify-center">
    <Spinner />
  </div>
);

const Content = ({ tab }: { tab: TabNode<Pane> }) => {
  const { close } = useWorkspace();
  const pane = tab.data;
  switch (pane.kind) {
    case 'session':
      return <SessionPane id={pane.id} />;
    case 'details':
      return <DetailsPane id={pane.id} />;
    case 'agents':
      return <AgentsPane />;
    case 'agent':
      return <AgentPane name={pane.name} />;
    case 'file':
      return <FileViewer path={pane.path} onDeleted={() => close(tab.id)} />;
    case 'preview':
      return <PreviewPane id={pane.id} />;
    case 'changes':
      return <ChangesPane id={pane.id} />;
    case 'terminal':
      return <TerminalPane id={pane.id} cwd={pane.cwd} />;
    case 'overview':
      return <Overview />;
    case 'activity':
      return <ActivityPane />;
    case 'classifier':
      return <Classifier />;
    case 'system':
      return <System />;
    case 'settings':
      return <Settings />;
  }
};

export const TabContent = ({ tab }: { tab: TabNode<Pane> }) => (
  <Guard>
    <Suspense fallback={<Loading />}>
      <Content tab={tab} />
    </Suspense>
  </Guard>
);
