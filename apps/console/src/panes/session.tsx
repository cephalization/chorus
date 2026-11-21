import { useQuery } from '@rocicorp/zero/react';
import { Info, MessagesSquare, Pin } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useParentTabState } from 'react-resizable-panels';
import { Blank } from '@/components/blank';
import { Composer } from '@/components/composer';
import { DecisionSplit } from '@/components/decisions';
import { Facts, Frame, PaneHeader, Stack } from '@/components/layout';
import { Panel } from '@/components/stat';
import { Dot, ToneBadge } from '@/components/status';
import { Transcript, type TranscriptLine } from '@/components/transcript';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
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
import { useFocus, useWorkspace } from '@/workspace/store';

export const sessionTitle = (session: Session) => session.roomId || shortId(session.id);
const title = sessionTitle;

const Details = ({ session, pinned }: { session: Session; pinned: boolean }) => {
  const { open } = useWorkspace();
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
    <div className="h-full overflow-y-auto">
      <Stack className="p-4">
        <Panel
          title={title(session)}
          description={pinned ? 'Kept open in this tab' : 'The session tab used last'}
        >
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
        {!pinned && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => open({ kind: 'details', id: session.id })}
          >
            <Pin />
            Keep these details open in their own tab
          </Button>
        )}
      </Stack>
    </div>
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
  // Replies are played only while this tab is the one shown in its tabset.
  const visible = useParentTabState()?.isVisible ?? true;
  const room = useRoom(session.id, who, joinable && joined, visible);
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

/** One conversation: its transcript, and for a web session the controls to take part. */
export const SessionPane = ({ id }: { id: string }) => {
  const [session, result] = useQuery(queries.sessions.byId({ id }));
  if (!session) {
    return (
      <Blank
        icon={MessagesSquare}
        title={result.type === 'complete' ? 'This session is not recorded' : 'Loading the session…'}
        className="h-full"
      >
        {result.type === 'complete' && 'It may have been removed. Close this tab.'}
      </Blank>
    );
  }
  return <Conversation key={session.id} session={session} />;
};

/** Facts about one session: the one named, or else whichever session tab was used last. */
export const DetailsPane = ({ id }: { id?: string | undefined }) => {
  const focused = useFocus().sessionId;
  const shown = id ?? focused;
  const [session, result] = useQuery(queries.sessions.byId({ id: shown ?? '' }));
  if (!shown) {
    return (
      <Blank icon={Info} title="No session is open" className="h-full">
        Open a session from the Sessions panel. This tab shows the one used last.
      </Blank>
    );
  }
  if (!session) {
    return (
      <Blank
        icon={Info}
        title={result.type === 'complete' ? 'This session is not recorded' : 'Loading the session…'}
        className="h-full"
      />
    );
  }
  return <Details session={session} pinned={id !== undefined} />;
};
