import { useQuery } from '@rocicorp/zero/react';
import { Link, useParams } from '@tanstack/react-router';
import { Info, MessagesSquare } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Blank } from '@/components/blank';
import { Composer } from '@/components/composer';
import { DecisionSplit } from '@/components/decisions';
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
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { useWide } from '@/hooks/use-wide';
import { dateTime, initials, shortId } from '@/lib/format';
import {
  endSession,
  takeJoinWhenOpened,
  unlockAudio,
  useIdentity,
  useRoom,
  type Identity,
} from '@/lib/room';
import { Ago, Elapsed } from '@/lib/time';
import { useRuntime } from '@/zero/hooks';
import { queries } from '@/zero/queries';
import type { Session } from '@/zero/schema';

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

const Details = ({ session }: { session: Session }) => {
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

const Conversation = ({ session, wide }: { session: Session; wide: boolean }) => {
  const runtime = useRuntime();
  const who = useIdentity();
  const [rows] = useQuery(queries.lines({ sessionId: session.id, limit: 1500 }));
  const synced = useMemo(() => [...rows].reverse(), [rows]);
  const live = session.endedAt == null;
  /** Only sessions made in a browser can be joined from one. */
  const joinable = live && session.host === 'web';
  const [joined, setJoined] = useState(() => takeJoinWhenOpened(session.id));
  const room = useRoom(session.id, who, joinable && joined);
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
        {!wide && (
          <Sheet>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="size-7" aria-label="Session details">
                <Info />
              </Button>
            </SheetTrigger>
            <SheetContent className="gap-0">
              <SheetHeader>
                <SheetTitle>Session details</SheetTitle>
              </SheetHeader>
              <div className="min-h-0 flex-1">
                <Details session={session} />
              </div>
            </SheetContent>
          </Sheet>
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
      {!live && (
        <div className="flex shrink-0 items-center justify-between gap-4 border-t p-4">
          <p className="text-muted-foreground text-sm">
            This session has ended, so nothing more can be said in it.
          </p>
          <NewSession />
        </div>
      )}
    </Frame>
  );
};

export const Sessions = () => {
  const { id } = useParams({ strict: false });
  const [sessions, result] = useQuery(queries.sessions.recent());
  const session = sessions.find((s) => s.id === id) ?? (id ? undefined : sessions[0]);
  const wide = useWide();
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
    <ResizablePanelGroup orientation="horizontal">
      <ResizablePanel defaultSize="16rem" minSize="12rem" maxSize="28rem">
        <Frame>
          <PaneHeader title="Sessions" description={`${sessions.length} most recent`}>
            <NewSession />
          </PaneHeader>
          <SessionList sessions={sessions} selected={session?.id} />
        </Frame>
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel minSize="20rem">
        {session ? (
          <Conversation key={session.id} session={session} wide={wide} />
        ) : (
          <Blank
            icon={MessagesSquare}
            title="That session is not in the recent list"
            className="h-full"
          />
        )}
      </ResizablePanel>
      {wide && (
        <>
          <ResizableHandle />
          <ResizablePanel defaultSize="20rem" minSize="16rem" maxSize="32rem">
            {session && <Details session={session} />}
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  );
};
