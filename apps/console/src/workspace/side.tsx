/**
 * The side panel: four lists to pick from, as tabs along its top where it sits beside the
 * workspace. Picking a row opens a tab.
 */
import { STATUS, atWork } from '@/lib/agents';
import { useQuery } from '@rocicorp/zero/react';
import { MAIN_SESSION_ID } from '@chorus/host-web/protocol';
import type { SessionWork } from '@chorus/ops/rows';
import {
  Archive,
  Bot,
  ChevronRight,
  FolderTree,
  Gauge,
  House,
  Info,
  MessagesSquare,
  PanelRight,
  type LucideIcon,
} from 'lucide-react';
import { Suspense, lazy, useState, type ReactNode } from 'react';
import { Blank } from '@/components/blank';
import { Frame, PaneHeader } from '@/components/layout';
import { NewSession } from '@/components/new-session';
import { CallerNames } from '@/components/call';
import { Dot, type Tone } from '@/components/status';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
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
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { bytes, clock, compact, ms, percent } from '@/lib/format';
import { unreadIn, useSeen, useUnread } from '@/lib/seen';
import { setArchived } from '@/lib/sessions';
import { Ago } from '@/lib/time';
import { cn } from '@/lib/utils';
import { isMain, sessionTitle } from '@/panes/session';
import type { Session } from '@/zero/schema';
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
      // Full width: a row that sits in a wrapper of its own would otherwise be as wide as its text.
      className={cn('w-full', current ? 'bg-accent' : focus.open.has(id) && 'bg-accent/40')}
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

const WORK: Record<SessionWork['state'], [Tone, string]> = {
  working: ['info', 'working'],
  finished: ['live', 'finished'],
  failed: ['stop', 'failed'],
};

/**
 * The groups of the sessions list, by what a session needs from the person looking:
 *
 *   yours    its work finished or failed, or a reply came, and this browser has not shown it
 *   working  a worker is on a piece of work in it
 *   quiet    everything else
 *
 * "Not shown" is what this browser records (`lib/seen`), so opening the session moves it to
 * quiet, and another person's browser groups it by what they have opened.
 */
type Group = 'yours' | 'working' | 'quiet';
const GROUPS: ReadonlyArray<{ id: Group; label: string; tone: Tone; hint: string }> = [
  {
    id: 'yours',
    label: 'Needs you',
    tone: 'warn',
    hint: 'Work finished or failed, or a reply came, and you have not opened it since.',
  },
  { id: 'working', label: 'Working', tone: 'info', hint: 'A worker is on a piece of work.' },
  { id: 'quiet', label: 'Quiet', tone: 'muted', hint: 'Nothing new since you looked.' },
];
const groupOf = (session: Session, seen: Readonly<Record<string, string>>): Group =>
  session.work?.state === 'working' ? 'working' : unreadIn(seen, session) ? 'yours' : 'quiet';

const SessionRow = ({ session, group }: { session: Session; group?: Group }) => {
  const talking = Object.keys(session.callers).length > 0;
  const work = session.work ? WORK[session.work.state] : undefined;
  const unread = useUnread(session);
  const archived = session.archivedAt != null;
  const [error, setError] = useState(false);
  return (
    // The row is a button, so the archive button sits beside it, not inside it. It shows
    // when the row is pointed at or reached with the keyboard.
    <div className="group/session relative">
      <Row
        pane={{ kind: 'session', id: session.id }}
        media={
          <Dot
            tone={talking ? 'live' : group === 'yours' && !work ? 'warn' : (work?.[0] ?? 'muted')}
            pulse={talking || session.work?.state === 'working'}
          />
        }
        title={
          <span
            className={cn('flex min-w-0 items-center gap-1.5', unread && !group && 'font-semibold')}
          >
            <span className="truncate">{sessionTitle(session)}</span>
            {/* In a group the heading already says so. */}
            {unread && !group && (
              <span
                className="bg-primary size-1.5 shrink-0 rounded-full"
                aria-label="New since you looked"
              />
            )}
          </span>
        }
        description={
          isMain(session) ? (
            'Always open'
          ) : group === 'working' && session.work?.text ? (
            // What the worker last reported.
            session.work.text
          ) : group === 'yours' ? (
            <>
              {session.work?.state === 'finished'
                ? 'Work finished'
                : session.work?.state === 'failed'
                  ? 'Work failed'
                  : 'New reply'}{' '}
              · <Ago t={session.work?.t ?? session.lastActivity} />
            </>
          ) : (
            <>
              {work ? `${work[1]} · ` : ''}
              <Ago t={session.lastActivity} />
              {session.repo ? ` · ${session.repo}` : ''}
            </>
          )
        }
        trailing={talking ? <CallerNames callers={session.callers} /> : undefined}
      />
      {!archived && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size="icon"
              className={cn(
                // Where there is no hover (a finger), it is always there, and a finger wide.
                'bg-background absolute top-1/2 right-2 size-7 -translate-y-1/2 opacity-0 transition-opacity group-hover/session:opacity-100 focus-visible:opacity-100 pointer-coarse:size-9 pointer-coarse:opacity-100',
                error && 'text-stop opacity-100',
              )}
              aria-label={`Archive ${sessionTitle(session)}`}
              onClick={() => {
                setError(false);
                setArchived(session.id, true).catch(() => setError(true));
              }}
            >
              <Archive />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right" className="max-w-56">
            {error
              ? 'It could not be archived. Try again.'
              : 'Archive: take it off this list. Nothing is deleted, and a new message in it brings it back.'}
          </TooltipContent>
        </Tooltip>
      )}
    </div>
  );
};

/**
 * The main room, set apart above the list: it is where people gather, not one more piece of
 * work. It shows who has it open and who is talking in it.
 */
const MainRoom = ({ session }: { session: Session }) => {
  const { open } = useWorkspace();
  const focus = useFocus();
  const unread = useUnread(session);
  const current = focus.sessionId === session.id;
  const here = Object.values(session.participants);
  const talking = Object.keys(session.callers).length;
  return (
    <div className="shrink-0 border-b p-2">
      <button
        type="button"
        onClick={() => open({ kind: 'session', id: session.id })}
        aria-current={current || undefined}
        className={cn(
          'hover:bg-accent/60 focus-visible:ring-ring/50 flex w-full items-start gap-2.5 rounded-md px-3 py-2 text-left text-sm outline-none focus-visible:ring-[3px]',
          current && 'bg-accent',
        )}
      >
        {/* As tall as the first line, so that it sits beside the name. */}
        <House className="stroke-primary h-lh size-4 shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 font-medium">
            Main room
            {unread && (
              <span
                className="bg-primary size-1.5 shrink-0 rounded-full"
                aria-label="New since you looked"
              />
            )}
          </span>
          <span className="text-muted-foreground block truncate text-xs">
            {here.length === 0
              ? 'Nobody is here'
              : `${here.slice(0, 3).join(', ')}${here.length > 3 ? ` and ${here.length - 3} more` : ''} ${here.length === 1 ? 'is' : 'are'} here`}
            {talking > 0 && ` · ${talking} talking`}
          </span>
        </span>
        <CallerNames callers={session.callers} />
      </button>
    </div>
  );
};

const GroupHeading = ({ group, count }: { group: (typeof GROUPS)[number]; count: number }) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <h3
        className={cn(
          'flex items-center gap-2 px-3 pt-3 pb-1 text-xs font-medium first:pt-1',
          group.id === 'yours' ? 'text-warn' : 'text-muted-foreground',
        )}
      >
        {group.label}
        <span className="tabular-nums opacity-70">{count}</span>
      </h3>
    </TooltipTrigger>
    <TooltipContent side="right" className="max-w-56">
      {group.hint}
    </TooltipContent>
  </Tooltip>
);

const SessionsSide = ({ tabs }: { tabs: boolean }) => {
  const { open } = useWorkspace();
  const [main] = useQuery(queries.sessions.byId({ id: MAIN_SESSION_ID }));
  const [sessions, result] = useQuery(queries.sessions.open());
  const [archived] = useQuery(queries.sessions.archived());
  const seen = useSeen();
  const others = sessions.filter((session) => !isMain(session));
  const grouped = GROUPS.map((group) => ({
    group,
    sessions: others.filter((session) => groupOf(session, seen) === group.id),
  })).filter(({ sessions }) => sessions.length > 0);
  const actions = (
    <>
      <IconAction
        icon={Info}
        label="Details of the session used last"
        onClick={() => open({ kind: 'details' })}
      />
      <NewSession />
    </>
  );
  return (
    <Frame>
      {/* Under the side panel's tabs the name is already shown, so there is no header. */}
      {!tabs && <PaneHeader title="Sessions">{actions}</PaneHeader>}
      {main && <MainRoom session={main} />}
      <List>
        {grouped.map(({ group, sessions }) => (
          <section key={group.id} aria-label={group.label} className="flex flex-col gap-1">
            <GroupHeading group={group} count={sessions.length} />
            {sessions.map((session) => (
              <SessionRow key={session.id} session={session} group={group.id} />
            ))}
          </section>
        ))}
        {others.length === 0 && (
          <p className="text-muted-foreground px-3 py-2 text-xs">
            {result.type === 'complete'
              ? 'No sessions are open. Ask for work in the main room and the agent opens one, or create one.'
              : 'Loading sessions…'}
          </p>
        )}
      </List>
      {archived.length > 0 && (
        // Fixed to the bottom of the panel and closed until asked for; open, it scrolls by
        // itself and leaves the open sessions in view.
        <Collapsible className="shrink-0 border-t">
          <CollapsibleTrigger className="text-muted-foreground hover:text-foreground hover:bg-accent/40 flex w-full items-center gap-1.5 px-4 py-2 text-xs [&[data-state=open]>svg:first-child]:rotate-90">
            <ChevronRight className="size-3.5 transition-transform" />
            <Archive className="size-3.5" />
            Archived
            <span className="tabular-nums">({archived.length})</span>
          </CollapsibleTrigger>
          <CollapsibleContent className="max-h-[40vh] overflow-y-auto border-t">
            <ItemGroup className="gap-1 p-2">
              {archived.map((session) => (
                <SessionRow key={session.id} session={session} />
              ))}
            </ItemGroup>
            <p className="text-muted-foreground px-4 pb-2 text-xs">
              A new message in an archived session brings it back.
            </p>
          </CollapsibleContent>
        </Collapsible>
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

const AgentsSide = ({ tabs }: { tabs: boolean }) => {
  const { open } = useWorkspace();
  const runtime = useRuntime();
  const [agents, result] = useQuery(queries.agents());
  return (
    <Frame>
      <PaneHeader
        title={tabs ? (runtime?.model ?? 'No model') : 'Agents'}
        description={tabs ? undefined : (runtime?.model ?? undefined)}
        className={tabs ? 'min-h-10 py-1' : undefined}
      >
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
                <Dot tone={atWork(agent.status) ? 'info' : 'muted'} pulse={atWork(agent.status)} />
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

const MonitorSide = ({ tabs }: { tabs: boolean }) => {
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
      {!tabs && <PaneHeader title="Monitor" />}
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

const TABS: ReadonlyArray<{ id: Activity; label: string; icon: LucideIcon }> = [
  { id: 'sessions', label: 'Sessions', icon: MessagesSquare },
  { id: 'files', label: 'Files', icon: FolderTree },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'monitor', label: 'Monitor', icon: Gauge },
];

/** The four lists as tabs. The names are shown where the panel is wide enough for them. */
const SideTabs = ({ activity }: { activity: Activity }) => {
  const { show } = useWorkspace();
  const [sessions] = useQuery(queries.sessions.open());
  const [agents] = useQuery(queries.agents());
  const seen = useSeen();
  const yours = sessions.filter((s) => !isMain(s) && groupOf(s, seen) === 'yours').length;
  const busy = agents.some((agent) => atWork(agent.status));
  return (
    <Tabs
      value={activity}
      onValueChange={(next) => show(next as Activity)}
      // The same strip as the tabs of the workspace beside it.
      className="@container bg-muted/40 shrink-0 border-b px-2"
    >
      <TabsList variant="line" className="w-full">
        {TABS.map(({ id, label, icon: Icon }) => (
          <TabsTrigger
            key={id}
            value={id}
            aria-label={label}
            className="min-w-0 flex-auto px-1.5 text-xs"
          >
            <Icon className="size-3.5 @[16rem]:hidden" aria-hidden />
            <span className="truncate @max-[16rem]:hidden">{label}</span>
            {id === 'sessions' && yours > 0 && (
              <span className="flex" role="img" aria-label={`${yours} need you`}>
                <Dot tone="warn" />
              </span>
            )}
            {id === 'agents' && busy && <Dot tone="info" pulse />}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
};

const Panel = ({ activity, tabs }: { activity: Activity; tabs: boolean }) => {
  switch (activity) {
    case 'sessions':
      return <SessionsSide tabs={tabs} />;
    case 'files':
      return <FilesSide />;
    case 'agents':
      return <AgentsSide tabs={tabs} />;
    case 'monitor':
      return <MonitorSide tabs={tabs} />;
  }
};

export const Side = ({
  activity,
  tabs = false,
}: {
  activity: Activity;
  /** Beside the workspace the panel has its own tabs; as a sheet it is picked from outside. */
  tabs?: boolean;
}) =>
  tabs ? (
    <div className="bg-sidebar flex h-full min-h-0 flex-col">
      <SideTabs activity={activity} />
      <div className="min-h-0 flex-1">
        <Panel activity={activity} tabs />
      </div>
    </div>
  ) : (
    <Panel activity={activity} tabs={false} />
  );
