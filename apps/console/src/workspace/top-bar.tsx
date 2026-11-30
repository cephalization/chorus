/**
 * One line along the top of the console: a way to anything by name, the voice call this
 * browser is in, whether the data is current, and the account.
 */
import { MAIN_ROOM_NAME, MAIN_SESSION_ID } from '@chorus/host-web/protocol';
import { dropAllDatabases } from '@rocicorp/zero';
import { useConnectionState, useQuery } from '@rocicorp/zero/react';
import {
  Archive,
  AudioLines,
  Ellipsis,
  House,
  LogOut,
  Mic,
  MonitorPlay,
  MicOff,
  Moon,
  PanelLeft,
  PhoneOff,
  Plus,
  RotateCcw,
  Search,
  Settings,
  SquareTerminal,
  Sun,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { NewSessionDialog } from '@/components/new-session';
import { Dot, type Tone } from '@/components/status';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { STATUS, atWork } from '@/lib/agents';
import { auth, previewAddress, useUser } from '@/lib/auth';
import { at } from '@/lib/base';
import { useFiles } from '@/lib/files';
import { initials } from '@/lib/format';
import { toggleTheme, useDark } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { Elapsed, useNow } from '@/lib/time';
import { leaveCall, setMuted, useCall } from '@/lib/voice';
import { isMain, sessionTitle } from '@/panes/session';
import { useRuntime } from '@/zero/hooks';
import { queries } from '@/zero/queries';
import { useFocus, useWorkspace } from './store.ts';
import { ICONS, tabId, type Pane } from './tabs.ts';

/** Signing out also removes this browser's synced copy of the data. */
const signOut = async () => {
  await auth.signOut();
  await dropAllDatabases().catch(() => {});
  location.assign(at('/'));
};

const VIEWS: ReadonlyArray<{ pane: Pane; label: string; words: string }> = [
  { pane: { kind: 'overview' }, label: 'Overview', words: 'monitor live sessions' },
  { pane: { kind: 'activity' }, label: 'Activity', words: 'monitor events log' },
  { pane: { kind: 'classifier' }, label: 'Classifier', words: 'monitor decisions turn' },
  { pane: { kind: 'system' }, label: 'System', words: 'monitor cpu memory' },
  { pane: { kind: 'agents' }, label: 'Agents: latest turns', words: 'speaker worker' },
  { pane: { kind: 'details' }, label: 'Details of the session used last', words: 'info' },
  { pane: { kind: 'settings' }, label: 'Settings', words: 'models account people secrets' },
];

/**
 * What the buttons beside the "Go to" field do, also offered inside it: a new session, the
 * terminal, and the preview of the session in view when a worker is showing one.
 */
const useActions = () => {
  const { open, terminal } = useWorkspace();
  const user = useUser();
  const focus = useFocus();
  const [session] = useQuery(queries.sessions.byId({ id: focus.sessionId ?? '' }));
  const [previews, setPreviews] = useState<string>();
  useEffect(() => {
    void previewAddress().then(setPreviews);
  }, []);
  const repo = session?.repo?.split('/')[1];
  const hasTerminal = [...focus.open].some((id) => id.startsWith('terminal:'));
  return {
    /** Only the owner has a shell in the sandbox. */
    terminal: user.owner
      ? {
          label: hasTerminal
            ? 'Go to the terminal'
            : repo
              ? `New terminal in ${repo}`
              : 'New terminal in the sandbox',
          // A new one starts where the workers keep the repository of the session in view.
          run: () => terminal(repo ? `/work/repos/${repo}` : undefined),
        }
      : undefined,
    preview:
      session && session.previewPort != null && previews
        ? {
            label: `Preview of ${sessionTitle(session)}`,
            detail: `The server a worker is showing for this session (port ${session.previewPort} in the sandbox).`,
            run: () =>
              open(
                { kind: 'preview', id: session.id },
                { beside: tabId({ kind: 'session', id: session.id }) },
              ),
          }
        : undefined,
  };
};
type Actions = ReturnType<typeof useActions>;

/** A button of the bar that is only an icon, named by its tooltip. */
const BarIcon = ({
  label,
  detail,
  onClick,
  pressed,
  children,
}: {
  label: string;
  detail?: string;
  onClick: () => void;
  pressed?: boolean;
  children: ReactNode;
}) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <Button
        variant="ghost"
        size="icon"
        className="relative size-8 shrink-0"
        aria-label={label}
        aria-pressed={pressed}
        onClick={onClick}
      >
        {children}
        {/* Under a finger the button is as large as a finger, without looking larger. */}
        <span
          className="absolute top-1/2 left-1/2 size-[max(100%,2.75rem)] -translate-1/2 pointer-fine:hidden"
          aria-hidden
        />
      </Button>
    </TooltipTrigger>
    <TooltipContent side="bottom" className="max-w-64">
      {detail ?? label}
    </TooltipContent>
  </Tooltip>
);

type GoToProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actions: Actions;
  onNewSession: () => void;
};

/**
 * What the "Go to" window lists. It is drawn only while the window is open, so the lists of
 * sessions, agents and files are read then and not for as long as the console is.
 */
const GoToList = ({ onOpenChange, actions, onNewSession }: Omit<GoToProps, 'open'>) => {
  const workspace = useWorkspace();
  const [sessions] = useQuery(queries.sessions.open());
  const [archived] = useQuery(queries.sessions.archived());
  const [agents] = useQuery(queries.agents());
  const { files } = useFiles();
  const go = (pane: Pane) => {
    onOpenChange(false);
    workspace.open(pane);
  };
  const run = (action: () => void) => () => {
    onOpenChange(false);
    action();
  };
  const SessionIcon = ICONS.session;
  const FileIcon = ICONS.file;
  const AgentIcon = ICONS.agent;
  return (
    <>
      <CommandInput placeholder="Go to a session, file, agent or view" />
      <CommandList className="max-h-[min(60vh,28rem)]">
        <CommandEmpty>Nothing has that name.</CommandEmpty>
        <CommandGroup heading="Actions">
          <CommandItem value="action new session create room" onSelect={run(onNewSession)}>
            <Plus />
            New session
          </CommandItem>
          {actions.terminal && (
            <CommandItem
              value="action terminal shell sandbox new"
              onSelect={run(actions.terminal.run)}
            >
              <SquareTerminal />
              {actions.terminal.label}
            </CommandItem>
          )}
          {actions.preview && (
            <CommandItem value="action preview server worker" onSelect={run(actions.preview.run)}>
              <MonitorPlay />
              <span className="truncate">{actions.preview.label}</span>
            </CommandItem>
          )}
        </CommandGroup>
        <CommandGroup heading="Sessions">
          <CommandItem
            value={`session ${MAIN_ROOM_NAME}`}
            onSelect={() => go({ kind: 'session', id: MAIN_SESSION_ID })}
          >
            <House />
            {MAIN_ROOM_NAME}
          </CommandItem>
          {sessions
            .filter((session) => !isMain(session))
            .map((session) => (
              <CommandItem
                key={session.id}
                value={`session ${sessionTitle(session)} ${session.repo ?? ''} ${session.id}`}
                onSelect={() => go({ kind: 'session', id: session.id })}
              >
                <SessionIcon />
                <span className="truncate">{sessionTitle(session)}</span>
                {session.work?.state === 'working' && (
                  <span className="text-muted-foreground ml-auto shrink-0 text-xs">working</span>
                )}
              </CommandItem>
            ))}
          {archived.map((session) => (
            <CommandItem
              key={session.id}
              value={`session archived ${sessionTitle(session)} ${session.id}`}
              onSelect={() => go({ kind: 'session', id: session.id })}
            >
              <Archive />
              <span className="truncate">{sessionTitle(session)}</span>
              <span className="text-muted-foreground ml-auto shrink-0 text-xs">archived</span>
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandGroup heading="Views">
          {VIEWS.map(({ pane, label, words }) => {
            const Icon = ICONS[pane.kind];
            return (
              <CommandItem key={label} value={`view ${label} ${words}`} onSelect={() => go(pane)}>
                <Icon />
                {label}
              </CommandItem>
            );
          })}
        </CommandGroup>
        {agents.length > 0 && (
          <CommandGroup heading="Agents">
            {agents.map((agent) => (
              <CommandItem
                key={agent.name}
                value={`agent ${agent.name}`}
                onSelect={() => go({ kind: 'agent', name: agent.name })}
              >
                <AgentIcon />
                <span className="capitalize">{agent.name}</span>
                <span className="text-muted-foreground ml-auto shrink-0 text-xs">
                  {STATUS[agent.status]}
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {files && files.length > 0 && (
          <CommandGroup heading="Files">
            {files
              // A path ending in a slash is a directory listed without what is inside it.
              .filter((file) => !file.path.endsWith('/'))
              .slice(0, 400)
              .map((file) => (
                <CommandItem
                  key={file.path}
                  value={`file ${file.path}`}
                  onSelect={() => go({ kind: 'file', path: file.path })}
                >
                  <FileIcon />
                  <span className="truncate font-mono text-xs">/{file.path}</span>
                </CommandItem>
              ))}
          </CommandGroup>
        )}
      </CommandList>
    </>
  );
};

/** Everything that can be opened in a tab, found by typing part of its name. */
const GoTo = ({ open, ...props }: GoToProps) => (
  <CommandDialog
    open={open}
    onOpenChange={props.onOpenChange}
    title="Go to"
    description="Open a session, a file, an agent or a view in a tab, or start something new."
    showCloseButton={false}
    className="top-[20%] translate-y-0 sm:max-w-xl"
  >
    {open && <GoToList {...props} />}
  </CommandDialog>
);

/** Two things can be down: the sync connection to this browser, and the runtime itself. */
const Health = () => {
  const connection = useConnectionState();
  const runtime = useRuntime();
  const now = useNow(5000);
  const synced = connection.name === 'connected';
  const stale = runtime ? now - runtime.heartbeatAt > 15_000 : false;
  const [tone, label, detail]: [Tone, string, string] = !synced
    ? connection.name === 'connecting' || connection.name === 'initializing'
      ? ['warn', 'Connecting', 'Opening the sync connection. Cached data is shown meanwhile.']
      : [
          'stop',
          'Offline',
          `The sync connection is ${connection.name}. Showing the last data received.`,
        ]
    : !runtime
      ? ['warn', 'No runtime yet', 'Connected. The database has no runtime row yet.']
      : stale
        ? [
            'stop',
            'Runtime down',
            'No heartbeat from the runtime for 15 seconds. Showing the last recorded data.',
          ]
        : ['live', 'Live', 'Connected. The runtime heartbeat is current.'];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="text-muted-foreground flex shrink-0 items-center gap-1.5 px-1 text-xs"
          role="status"
          aria-label={label}
        >
          <Dot tone={tone} pulse={tone !== 'live'} />
          {/* All is well: on a phone the dot says so by itself. A fault is always named. */}
          <span className={tone === 'live' ? 'max-sm:hidden' : undefined}>{label}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-72">
        <p>{detail}</p>
        {runtime && (
          <p className="mt-1 opacity-80">
            {runtime.agent} · {runtime.release} · {runtime.model ?? 'no model'} · up{' '}
            <Elapsed since={runtime.startedAt} />
          </p>
        )}
      </TooltipContent>
    </Tooltip>
  );
};

/** The voice call this browser is in, wherever in the workspace you are looking. */
const Call = () => {
  const call = useCall();
  const { open } = useWorkspace();
  const [session] = useQuery(queries.sessions.byId({ id: call.sessionId ?? '' }));
  if (!call.sessionId || call.status === 'idle') return null;
  const id = call.sessionId;
  const joined = call.status === 'joined';
  return (
    <div className="border-live/40 flex h-8 min-w-0 shrink items-center rounded-md border">
      <button
        type="button"
        className="hover:bg-accent focus-visible:bg-accent flex h-full min-w-0 items-center gap-2 rounded-l-md px-2.5 text-xs outline-none"
        aria-label={`${joined ? 'In voice' : 'Joining voice'} in ${session ? sessionTitle(session) : 'a session'}: go to it`}
        onClick={() => open({ kind: 'session', id })}
      >
        <Dot tone={joined ? 'live' : 'warn'} pulse={call.selfSpeaking} />
        {/* On a phone there is room for the mark and the two buttons, not for the name. */}
        <span className="truncate max-sm:hidden">
          {joined ? 'In voice' : 'Joining voice'} · {session ? sessionTitle(session) : 'a session'}
        </span>
      </button>
      <Button
        variant="ghost"
        size="icon"
        className="size-8 rounded-none"
        aria-label={call.muted ? 'Unmute your microphone' : 'Mute your microphone'}
        onClick={() => setMuted(!call.muted)}
      >
        {call.muted ? <MicOff className="text-stop" /> : <Mic />}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="size-8 rounded-l-none"
        aria-label="Leave voice"
        onClick={leaveCall}
      >
        <PhoneOff />
      </Button>
    </div>
  );
};

/** How many agents are in the middle of a turn. It opens the agents panel. */
const AtWork = () => {
  const { show } = useWorkspace();
  const [agents] = useQuery(queries.agents());
  const busy = agents.filter((agent) => atWork(agent.status));
  if (busy.length === 0) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground flex shrink-0 items-center gap-1.5 px-1 text-xs outline-none"
          onClick={() => show('agents')}
        >
          <Dot tone="info" pulse />
          {busy.length} at work
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-72">
        {busy.map((agent) => `${agent.name} is ${STATUS[agent.status]}`).join(' · ')}
      </TooltipContent>
    </Tooltip>
  );
};

/** The less-used controls: settings, the theme, the tab layout. */
const More = () => {
  const { reset, open } = useWorkspace();
  const dark = useDark();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          aria-label="More: settings, theme, tab layout"
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuItem onSelect={() => open({ kind: 'settings' })}>
          <Settings />
          Settings
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={toggleTheme}>
          {dark ? <Sun /> : <Moon />}
          {dark ? 'Light theme' : 'Dark theme'}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={reset}>
          <RotateCcw />
          Reset the tab layout
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

const Account = ({ compact }: { compact: boolean }) => {
  const user = useUser();
  const { open, reset } = useWorkspace();
  const dark = useDark();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Account: ${user.name}`}
          className="focus-visible:ring-ring flex size-8 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-1"
        >
          <Avatar className="size-7">
            <AvatarFallback className="text-xs">{initials(user.name)}</AvatarFallback>
          </Avatar>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>
          <div className="truncate">{user.name}</div>
          <div className="text-muted-foreground truncate text-xs font-normal">{user.email}</div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => open({ kind: 'settings' })}>
          <Settings />
          Settings
        </DropdownMenuItem>
        {compact && (
          // In a narrow window there is no separate menu for these.
          <>
            <DropdownMenuItem onSelect={toggleTheme}>
              {dark ? <Sun /> : <Moon />}
              {dark ? 'Light theme' : 'Dark theme'}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={reset}>
              <RotateCcw />
              Reset the tabs
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onSelect={() => void signOut()}>
          <LogOut />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export const TopBar = ({
  sideShown,
  onToggleSide,
  compact = false,
}: {
  sideShown: boolean;
  onToggleSide: () => void;
  /**
   * In a window too narrow for a side panel beside the tabs: the field takes the width that
   * is left, the name of the console is left out, and the two menus are one.
   */
  compact?: boolean;
}) => {
  const { open } = useWorkspace();
  const actions = useActions();
  const [going, setGoing] = useState(false);
  const [creating, setCreating] = useState(false);
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      setGoing((open) => !open);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <header
      className={cn(
        'bg-sidebar flex h-11 shrink-0 items-center border-b px-2 [@media(max-height:420px)]:h-9',
        compact ? 'gap-1' : 'gap-3',
      )}
    >
      {/* Three parts: the middle one is centred because the outer two take equal shares. In a
          narrow window the middle one takes what the other two leave. */}
      <div className={cn('flex min-w-0 items-center gap-1', !compact && 'flex-1')}>
        <BarIcon
          label={sideShown ? 'Hide the side panel' : 'Show the side panel'}
          pressed={sideShown}
          onClick={onToggleSide}
        >
          <PanelLeft />
        </BarIcon>
        <a
          href={at('/')}
          hidden={compact}
          aria-label="Chorus: go to the main room"
          className="focus-visible:ring-ring flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-sm font-semibold outline-none focus-visible:ring-1"
          onClick={(event) => {
            // Inside the console this is a tab, not a page load.
            event.preventDefault();
            open({ kind: 'session', id: MAIN_SESSION_ID });
          }}
        >
          <AudioLines className="stroke-primary size-4 shrink-0" aria-hidden />
          <span className="truncate max-lg:hidden">Chorus</span>
        </a>
      </div>
      <div
        className={cn(
          'flex min-w-0 items-center gap-1',
          compact ? 'flex-1' : 'w-full max-w-xl shrink',
        )}
      >
        <BarIcon
          label="New session"
          detail="New session: a room for typing and talking, with a repository if you name one."
          onClick={() => setCreating(true)}
        >
          <Plus />
        </BarIcon>
        <Button
          variant="outline"
          size="sm"
          className="text-muted-foreground bg-background h-8 min-w-0 flex-1 justify-start gap-2 pr-2.5 pl-2 font-normal"
          onClick={() => setGoing(true)}
        >
          <Search />
          <span className="flex-1 truncate text-left">
            {compact ? 'Go to' : 'Go to a session, file, agent or view'}
          </span>
          <kbd className="font-mono text-[0.6875rem] max-md:hidden">{mac ? '⌘K' : 'Ctrl K'}</kbd>
        </Button>
        {actions.terminal && (
          <BarIcon label={actions.terminal.label} onClick={actions.terminal.run}>
            <SquareTerminal />
          </BarIcon>
        )}
        {actions.preview && (
          <BarIcon
            label={actions.preview.label}
            detail={actions.preview.detail}
            onClick={actions.preview.run}
          >
            <MonitorPlay />
          </BarIcon>
        )}
      </div>
      <div
        className={cn(
          'flex min-w-0 items-center justify-end',
          compact ? 'shrink-0 gap-1' : 'flex-1 gap-2',
        )}
      >
        <Call />
        {!compact && <AtWork />}
        <Health />
        <div className="flex shrink-0 items-center gap-1">
          {!compact && <More />}
          <Account compact={compact} />
        </div>
      </div>
      <GoTo
        open={going}
        onOpenChange={setGoing}
        actions={actions}
        onNewSession={() => setCreating(true)}
      />
      <NewSessionDialog open={creating} onOpenChange={setCreating} />
    </header>
  );
};
