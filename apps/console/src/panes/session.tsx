import { useQuery } from '@rocicorp/zero/react';
import { Link, useParams } from '@tanstack/react-router';
import { Bot, FileText, FolderTree, Info, List, MessagesSquare, RotateCcw } from 'lucide-react';
import { Suspense, lazy, useCallback, useMemo, useRef, useState } from 'react';
import type { TabNode, WorkspaceModelInput } from 'react-resizable-panels';
import { AgentsPane } from '@/components/agents-pane';
import { Blank } from '@/components/blank';
import { Composer } from '@/components/composer';
import { DecisionSplit } from '@/components/decisions';
import { Dock, tabsOf, type DockHandle } from '@/components/dock';
import { Facts, Frame, PaneHeader, Stack } from '@/components/layout';
import { NewSession } from '@/components/new-session';
import { Panel } from '@/components/stat';
import { Dot, ToneBadge } from '@/components/status';
import { Transcript, type TranscriptLine } from '@/components/transcript';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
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
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';
import { useWide } from '@/hooks/use-wide';
import { dateTime, initials, shortId } from '@/lib/format';
import {
  endSession,
  resumeSession,
  takeJoinWhenOpened,
  unlockAudio,
  useIdentity,
  useRoom,
  type Identity,
} from '@/lib/room';
import { Ago, Elapsed } from '@/lib/time';
import { cn } from '@/lib/utils';
import { useRuntime } from '@/zero/hooks';
import { queries } from '@/zero/queries';
import type { Session } from '@/zero/schema';

// The tree and the viewer bring a syntax highlighter; they load when a files pane is shown.
const FilesPane = lazy(() => import('@/components/files').then((m) => ({ default: m.FilesPane })));
const FileViewer = lazy(() =>
  import('@/components/files').then((m) => ({ default: m.FileViewer })),
);

const title = (session: Session) => session.roomId || shortId(session.id);

const SessionList = ({
  sessions,
  selected,
}: {
  sessions: ReadonlyArray<Session>;
  selected?: string | undefined;
}) => (
  <ScrollArea className="min-h-0 flex-1">
    <ItemGroup className="gap-1 p-2">
      {sessions.map((session) => {
        const live = session.endedAt == null;
        return (
          <Item
            key={session.id}
            size="sm"
            asChild
            className={session.id === selected ? 'bg-accent' : undefined}
          >
            <Link to="/sessions/$id" params={{ id: session.id }}>
              <ItemMedia>
                <Dot tone={live ? 'live' : 'muted'} pulse={live} />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="w-full">
                  <span className="truncate">{title(session)}</span>
                </ItemTitle>
                <ItemDescription className="truncate">
                  {live ? <Elapsed since={session.startedAt} /> : dateTime(session.startedAt)}
                </ItemDescription>
              </ItemContent>
              <ItemActions className="text-muted-foreground text-xs tabular-nums">
                {session.utterances}
              </ItemActions>
            </Link>
          </Item>
        );
      })}
    </ItemGroup>
  </ScrollArea>
);

const Details = ({ session, onReset }: { session: Session; onReset: () => void }) => {
  const [classifications] = useQuery(
    queries.classifications.recent({ sessionId: session.id, classifier: 'turn', limit: 1000 }),
  );
  const counts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const g of classifications) out[g.decision] = (out[g.decision] ?? 0) + 1;
    return out;
  }, [classifications]);
  const people = Object.entries(session.participants);
  return (
    <ScrollArea className="h-full">
      <Stack className="p-4">
        <Panel title="Session">
          <Facts
            rows={[
              ['Host', session.host || '–'],
              ['Room', session.roomId || '–'],
              ['Space', session.spaceId ?? '–'],
              ['Started', dateTime(session.startedAt)],
              ['Duration', <Elapsed since={session.startedAt} until={session.endedAt} />],
              ['Lines transcribed', session.utterances],
              ['Replies', session.said],
              ['Id', session.id],
            ]}
          />
        </Panel>
        <Panel title="Reply decisions" description="Reply classifier result for each line">
          <DecisionSplit counts={counts} />
        </Panel>
        <Panel title={session.endedAt == null ? 'In the room' : 'In the room at the end'}>
          {people.length ? (
            <ul className="flex flex-col gap-2">
              {people.map(([id, name]) => (
                <li key={id} className="flex items-center gap-2 text-sm">
                  <Avatar className="size-6">
                    <AvatarFallback className="text-xs">{initials(name)}</AvatarFallback>
                  </Avatar>
                  <span className="truncate">{name}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground text-sm">Nobody.</p>
          )}
        </Panel>
        <Button variant="outline" size="sm" onClick={onReset}>
          <RotateCcw />
          Reset the pane layout
        </Button>
      </Stack>
    </ScrollArea>
  );
};

/**
 * Lines this browser has sent that the synced transcript does not show yet. They are drawn
 * straight away and dropped once the real line arrives.
 */
const usePending = (sessionId: string, who: Identity, lines: ReadonlyArray<TranscriptLine>) => {
  const [sent, setSent] = useState<ReadonlyArray<{ id: number; t: number; text: string }>>([]);
  const waiting = useMemo(() => {
    const mine = lines.filter((l) => l.speakerId === who.id);
    const used = new Set<string>();
    return sent.filter((s) => {
      const match = mine.find((l) => !used.has(l.id) && l.text === s.text && l.t >= s.t - 2000);
      if (match) used.add(match.id);
      return !match;
    });
  }, [sent, lines, who.id]);
  const pending: TranscriptLine[] = waiting.map((s) => ({
    id: `pending-${s.id}`,
    sessionId,
    seq: Number.MAX_SAFE_INTEGER,
    t: s.t,
    kind: 'utterance',
    speaker: who.name,
    speakerId: who.id,
    text: s.text,
    voicedMs: 0,
    interrupted: false,
    typed: true,
    classifications: [],
  }));
  const add = (text: string) =>
    setSent((all) => [...all.slice(-20), { id: Date.now() + Math.random(), t: Date.now(), text }]);
  return { pending, add };
};

const Conversation = ({ session }: { session: Session }) => {
  const runtime = useRuntime();
  const who = useIdentity();
  const [rows] = useQuery(queries.lines({ sessionId: session.id, limit: 1500 }));
  const synced = useMemo(() => [...rows].reverse(), [rows]);
  const live = session.endedAt == null;
  /** Only sessions made in a browser can be joined from one. */
  const joinable = live && session.host === 'web';
  const [joined, setJoined] = useState(() => takeJoinWhenOpened(session.id));
  const room = useRoom(session.id, who, joinable && joined);
  const [reopen, setReopen] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const { pending, add } = usePending(session.id, who, synced);
  const lines = useMemo(() => [...synced, ...pending], [synced, pending]);
  return (
    <Frame>
      <PaneHeader
        title={title(session)}
        description={
          live ? (
            <>
              Started <Ago t={session.startedAt} />
            </>
          ) : (
            `${dateTime(session.startedAt)} · ended: ${session.endReason ?? 'unknown'}`
          )
        }
      >
        <ToneBadge tone={live ? 'live' : 'muted'} className="gap-1.5">
          <Dot tone={live ? 'live' : 'muted'} pulse={live} />
          {live ? 'live' : 'ended'}
        </ToneBadge>
        {joinable && (
          <Button variant="outline" size="sm" onClick={() => void endSession(session.id)}>
            End session
          </Button>
        )}
      </PaneHeader>
      {lines.length ? (
        <Transcript lines={lines} agent={runtime?.agent ?? 'Agent'} speaking={session.speaking} />
      ) : (
        <Blank icon={MessagesSquare} title="Nothing said yet" className="flex-1">
          {joinable && 'Join and type a message. Replies are played as audio and shown as text.'}
        </Blank>
      )}
      {joinable &&
        (joined ? (
          <Composer
            state={room.state}
            name={who.name}
            replying={session.speaking != null}
            onInterrupt={room.interrupt}
            onSend={(text) => {
              const ok = room.send(text);
              if (ok) add(text);
              return ok;
            }}
            onLeave={() => setJoined(false)}
          />
        ) : (
          <div className="flex shrink-0 items-center justify-between gap-4 border-t p-4">
            <p className="text-muted-foreground text-sm">
              You are watching. Join to type and to listen to replies.
            </p>
            <Button
              size="sm"
              onClick={() => {
                // Audio may only start from a click; this is the click.
                unlockAudio();
                setJoined(true);
              }}
            >
              Join as {who.name}
            </Button>
          </div>
        ))}
      {!live &&
        (session.host === 'web' ? (
          <div className="flex shrink-0 items-center justify-between gap-4 border-t p-4">
            <p className={cn('text-sm', reopen.error ? 'text-stop' : 'text-muted-foreground')}>
              {reopen.error ??
                'Everyone left, so this session ended. Open it again to continue where it stopped.'}
            </p>
            <Button
              size="sm"
              disabled={reopen.busy}
              onClick={() => {
                // Audio may only start from a click; this is the click.
                unlockAudio();
                setReopen({ busy: true });
                resumeSession(session.id).then(
                  () => {
                    // The join happens once the synced session shows as live.
                    setJoined(true);
                    setReopen({ busy: false });
                  },
                  (e: unknown) =>
                    setReopen({ busy: false, error: e instanceof Error ? e.message : String(e) }),
                );
              }}
            >
              {reopen.busy && <Spinner />}
              Open again as {who.name}
            </Button>
          </div>
        ) : (
          <div className="flex shrink-0 items-center border-t p-4">
            <p className="text-muted-foreground text-sm">
              This session ended when the call did. A new call starts a new session.
            </p>
          </div>
        ))}
    </Frame>
  );
};

/** What a tab of the session page shows. */
type Pane =
  | { readonly kind: 'chat' | 'sessions' | 'files' | 'agents' | 'details' }
  | { readonly kind: 'file'; readonly path: string };

const FIXED = {
  chat: { title: 'Conversation', icon: MessagesSquare },
  sessions: { title: 'Sessions', icon: List },
  files: { title: 'Files', icon: FolderTree },
  agents: { title: 'Agents', icon: Bot },
  details: { title: 'Details', icon: Info },
} as const;

const fixed = (kind: keyof typeof FIXED) => ({
  id: kind,
  title: FIXED[kind].title,
  data: { kind } as Pane,
  disableClose: true,
});

const MAIN = 'main';

/** Lists on the left, the conversation and opened files in the middle, agents on the right. */
const WIDE: WorkspaceModelInput<Pane> = {
  version: 1,
  root: {
    type: 'split',
    orientation: 'horizontal',
    children: [
      {
        type: 'split',
        orientation: 'vertical',
        size: '272px',
        children: [
          { type: 'tabset', collapsible: true, tabs: [fixed('sessions')] },
          { type: 'tabset', collapsible: true, tabs: [fixed('files')] },
        ],
      },
      { type: 'tabset', id: MAIN, keepWhenEmpty: true, tabs: [fixed('chat')] },
      {
        type: 'split',
        orientation: 'vertical',
        size: '384px',
        children: [
          { type: 'tabset', collapsible: true, size: 62, tabs: [fixed('agents')] },
          { type: 'tabset', collapsible: true, size: 38, tabs: [fixed('details')] },
        ],
      },
    ],
  },
};

/** One pane at a time, for a window too narrow to split. */
const NARROW: WorkspaceModelInput<Pane> = {
  version: 1,
  root: {
    type: 'tabset',
    id: MAIN,
    tabs: [fixed('chat'), fixed('sessions'), fixed('files'), fixed('agents'), fixed('details')],
  },
};

const fileTab = (path: string) => `file:${path}`;

const Loading = () => (
  <div className="flex h-full items-center justify-center">
    <Spinner />
  </div>
);

export const Sessions = () => {
  const { id } = useParams({ strict: false });
  const [sessions, result] = useQuery(queries.sessions.recent());
  const session = sessions.find((s) => s.id === id) ?? (id ? undefined : sessions[0]);
  const wide = useWide();
  const dock = useRef<DockHandle<Pane>>(null);
  const model = wide ? WIDE : NARROW;

  const openFile = useCallback((path: string) => {
    const handle = dock.current;
    if (!handle) return;
    const tabs = tabsOf(handle.getModel());
    if (tabs.some(({ tab }) => tab.id === fileTab(path))) return handle.selectTab(fileTab(path));
    // Beside the conversation, wherever that has been dragged to.
    const tabsetId = tabs.find(({ tab }) => tab.id === 'chat')?.tabsetId;
    handle.addTab(
      { id: fileTab(path), title: path.split('/').at(-1) ?? path, data: { kind: 'file', path } },
      tabsetId ? { tabsetId } : undefined,
    );
  }, []);

  const content = useCallback(
    (tab: TabNode<Pane>) => {
      const pane = tab.data;
      switch (pane.kind) {
        case 'sessions':
          return (
            <Frame>
              <PaneHeader title={`${sessions.length} most recent`}>
                <NewSession />
              </PaneHeader>
              <SessionList sessions={sessions} selected={session?.id} />
            </Frame>
          );
        case 'chat':
          return session ? (
            <Conversation key={session.id} session={session} />
          ) : (
            <Blank
              icon={MessagesSquare}
              title="That session is not in the recent list"
              className="h-full"
            />
          );
        case 'details':
          return session ? (
            <Details session={session} onReset={() => dock.current?.setModel(model)} />
          ) : null;
        case 'agents':
          return <AgentsPane />;
        case 'files':
          return (
            <Suspense fallback={<Loading />}>
              <FilesPane onOpen={openFile} />
            </Suspense>
          );
        case 'file':
          return (
            <Suspense fallback={<Loading />}>
              <FileViewer path={pane.path} onDeleted={() => dock.current?.closeTab(tab.id)} />
            </Suspense>
          );
      }
    },
    [sessions, session, model, openFile],
  );

  if (!sessions.length) {
    return (
      <Blank
        icon={MessagesSquare}
        title={result.type === 'complete' ? 'No sessions yet' : 'Loading sessions…'}
        className="h-full"
      >
        {result.type === 'complete' && (
          <>
            A session starts when the agent joins a voice channel, or when you create one here.
            <span className="mt-4 block">
              <NewSession variant="default" />
            </span>
          </>
        )}
      </Blank>
    );
  }
  return (
    <Dock<Pane>
      key={wide ? 'wide' : 'narrow'}
      storageKey={wide ? 'teno-session-panes-wide' : 'teno-session-panes-narrow'}
      defaultModel={model}
      required={Object.keys(FIXED)}
      handle={dock}
      icon={(tab) => (tab.data.kind === 'file' ? FileText : FIXED[tab.data.kind].icon)}
    >
      {content}
    </Dock>
  );
};
