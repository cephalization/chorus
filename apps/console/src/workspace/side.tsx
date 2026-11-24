/** The panel beside the activity bar: a list to pick from. Picking opens a tab. */
import { useQuery } from '@rocicorp/zero/react';
import { Bot, Info, MessagesSquare, PanelRight, type LucideIcon } from 'lucide-react';
import { Suspense, lazy, type ReactNode } from 'react';
import { Blank } from '@/components/blank';
import { Frame, PaneHeader } from '@/components/layout';
import { NewSession } from '@/components/new-session';
import { Dot } from '@/components/status';
import { Button } from '@/components/ui/button';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { bytes, clock, compact, dateTime, ms, percent } from '@/lib/format';
import { Ago, Elapsed } from '@/lib/time';
import { cn } from '@/lib/utils';
import { sessionTitle } from '@/panes/session';
import { useMeasures, useRuntime } from '@/zero/hooks';
import { queries } from '@/zero/queries';
import { useFocus, useWorkspace, type Activity } from './store.ts';
import { ICONS, tabId, type Pane } from './tabs.ts';

// The tree brings a syntax highlighter; it loads when the files panel is first shown.
const FilesPane = lazy(() => import('@/components/files').then((m) => ({ default: m.FilesPane })));

/** A header button that is only an icon, named by its tooltip. */
const IconAction = ({
  icon: Icon,
  label,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
}) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <Button variant="ghost" size="icon" className="size-7" aria-label={label} onClick={onClick}>
        <Icon />
      </Button>
    </TooltipTrigger>
    <TooltipContent side="bottom">{label}</TooltipContent>
  </Tooltip>
);

/** One row of a side panel. It is marked while its tab is open, and more so while in use. */
const Row = ({
  pane,
  media,
  title,
  description,
  trailing,
}: {
  pane: Pane;
  media: ReactNode;
  title: ReactNode;
  description: ReactNode;
  trailing?: ReactNode;
}) => {
  const { open } = useWorkspace();
  const focus = useFocus();
  const id = tabId(pane);
  const current = focus.tabId === id || (pane.kind === 'session' && focus.sessionId === pane.id);
  return (
    <Item
      size="sm"
      asChild
      className={cn(current ? 'bg-accent' : focus.open.has(id) && 'bg-accent/40')}
    >
      <button type="button" className="text-left" onClick={() => open(pane)}>
        <ItemMedia>{media}</ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="w-full">
            <span className="truncate">{title}</span>
          </ItemTitle>
          <ItemDescription className="truncate">{description}</ItemDescription>
        </ItemContent>
        {trailing !== undefined && (
          <ItemActions className="text-muted-foreground text-xs tabular-nums">
            {trailing}
          </ItemActions>
        )}
      </button>
    </Item>
  );
};

const List = ({ children }: { children: ReactNode }) => (
  <div className="min-h-0 flex-1 overflow-y-auto">
    <ItemGroup className="gap-1 p-2">{children}</ItemGroup>
  </div>
);

const SessionsSide = () => {
  const { open } = useWorkspace();
  const [sessions, result] = useQuery(queries.sessions.recent());
  return (
    <Frame>
      <PaneHeader title="Sessions">
        <IconAction
          icon={Info}
          label="Details of the session used last"
          onClick={() => open({ kind: 'details' })}
        />
        <NewSession />
      </PaneHeader>
      {sessions.length ? (
        <List>
          {sessions.map((session) => {
            const live = session.endedAt == null;
            return (
              <Row
                key={session.id}
                pane={{ kind: 'session', id: session.id }}
                media={<Dot tone={live ? 'live' : 'muted'} pulse={live} />}
                title={sessionTitle(session)}
                description={
                  live ? <Elapsed since={session.startedAt} /> : dateTime(session.startedAt)
                }
                trailing={session.utterances}
              />
            );
          })}
        </List>
      ) : (
        <Blank
          icon={MessagesSquare}
          title={result.type === 'complete' ? 'No sessions yet' : 'Loading sessions…'}
          className="flex-1"
        >
          {result.type === 'complete' &&
            'Create a session to type or talk with the agent. With Discord set up, one also starts when the agent joins a voice channel.'}
        </Blank>
      )}
    </Frame>
  );
};

const FilesSide = () => {
  const { open } = useWorkspace();
  const focused = useFocus().tabId;
  return (
    <Suspense
      fallback={
        <div className="flex h-full items-center justify-center">
          <Spinner />
        </div>
      }
    >
      <FilesPane
        selected={focused?.startsWith('file:') ? focused.slice('file:'.length) : undefined}
        onOpen={(path) => open({ kind: 'file', path })}
      />
    </Suspense>
  );
};

const STATUS = { idle: 'idle', thinking: 'generating', tool: 'running a tool' } as const;

const AgentsSide = () => {
  const { open } = useWorkspace();
  const runtime = useRuntime();
  const [agents, result] = useQuery(queries.agents());
  return (
    <Frame>
      <PaneHeader title="Agents" description={runtime?.model ?? undefined}>
        <IconAction
          icon={PanelRight}
          label="Latest turns of each agent, in one tab"
          onClick={() => open({ kind: 'agents' })}
        />
      </PaneHeader>
      {agents.length ? (
        <List>
          {agents.map((agent) => (
            <Row
              key={agent.name}
              pane={{ kind: 'agent', name: agent.name }}
              media={
                <Dot
                  tone={agent.status === 'idle' ? 'muted' : 'info'}
                  pulse={agent.status !== 'idle'}
                />
              }
              title={<span className="capitalize">{agent.name}</span>}
              description={
                <>
                  {STATUS[agent.status]} · last active <Ago t={agent.updatedAt} />
                </>
              }
              trailing={`${compact(agent.turns)} turns`}
            />
          ))}
        </List>
      ) : (
        <Blank
          icon={Bot}
          title={result.type === 'complete' ? 'No agent turns yet' : 'Loading agents…'}
          className="flex-1"
        >
          {result.type === 'complete' &&
            (runtime?.model
              ? 'An agent is listed after its first turn.'
              : 'No model key is configured, so no agent runs.')}
        </Blank>
      )}
    </Frame>
  );
};

const MonitorSide = () => {
  const [live] = useQuery(queries.sessions.live());
  const [events] = useQuery(queries.events({ limit: 1 }));
  const [samples] = useQuery(queries.samples({ limit: 1 }));
  const classifier = useMeasures('turnClassifier', 120);
  const sample = samples[0];
  const event = events[0];
  const view = (
    kind: 'overview' | 'activity' | 'classifier' | 'system',
    description: ReactNode,
  ) => {
    const Icon = ICONS[kind];
    return (
      <Row
        pane={{ kind }}
        media={<Icon className="text-muted-foreground size-4" />}
        title={<span className="capitalize">{kind}</span>}
        description={description}
      />
    );
  };
  return (
    <Frame>
      <PaneHeader title="Monitor" />
      <List>
        {view('overview', `${live.length} live ${live.length === 1 ? 'session' : 'sessions'}`)}
        {view('activity', event ? `Last event at ${clock(event.t)}` : 'Nothing yet')}
        {view(
          'classifier',
          classifier.p50 === null ? 'No decisions yet' : `Median ${ms(classifier.p50)}`,
        )}
        {view(
          'system',
          sample ? `CPU ${percent(sample.cpu)} · ${bytes(sample.rss)}` : 'No samples yet',
        )}
      </List>
    </Frame>
  );
};

export const Side = ({ activity }: { activity: Activity }) => {
  switch (activity) {
    case 'sessions':
      return <SessionsSide />;
    case 'files':
      return <FilesSide />;
    case 'agents':
      return <AgentsSide />;
    case 'monitor':
      return <MonitorSide />;
  }
};
