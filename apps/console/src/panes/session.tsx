import { useQuery } from '@rocicorp/zero/react';
import {
  Archive,
  ArchiveRestore,
  Ellipsis,
  FolderGit2,
  Info,
  KeyRound,
  ListChecks,
  MessagesSquare,
  FileDiff,
  MonitorPlay,
  Pin,
  VolumeX,
} from 'lucide-react';
import { MAIN_ROOM_NAME, MAIN_SESSION_ID } from '@chorus/host-web/protocol';
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useParentTabState } from 'react-resizable-panels';
import { Blank } from '@/components/blank';
import { CallControls, CallerNames, Callers } from '@/components/call';
import { Composer } from '@/components/composer';
import { DecisionSplit } from '@/components/decisions';
import { Facts, Frame, PaneHeader, Stack } from '@/components/layout';
import { RepoDialog } from '@/components/repo-tag';
import { Panel } from '@/components/stat';
import { Dot, ToneBadge } from '@/components/status';
import { MoveBar } from '@/components/move-lines';
import { Transcript, type Selecting, type TranscriptLine } from '@/components/transcript';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Field, FieldContent, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { previewAddress, previewOf, useUser } from '@/lib/auth';
import {
  MAX_ATTACHMENTS,
  discard,
  imagesIn,
  imagesOnly,
  prepare,
  upload,
  type Draft,
} from '@/lib/attachments';
import { setAccounts, setArchived } from '@/lib/sessions';
import { cn } from '@/lib/utils';
import { dateTime, initials, shortId } from '@/lib/format';
import { unlockAudio, useIdentity, useRoom, type Identity } from '@/lib/room';
import { markSeen } from '@/lib/seen';
import { useCall, useRoomInfo } from '@/lib/voice';
import { Ago, Elapsed } from '@/lib/time';
import { useRuntime } from '@/zero/hooks';
import { queries } from '@/zero/queries';
import type { Session } from '@/zero/schema';
import { useFocus, useWorkspace } from '@/workspace/store';
import { tabId } from '@/workspace/tabs';

/** How many of a session's lines are loaded: at first, per request for more, and at most. */
const LINES_AT_FIRST = 1500;
const LINES_MORE = 5000;
const LINES_AT_MOST = 50_000;

export const isMain = (session: Pick<Session, 'id'>) => session.id === MAIN_SESSION_ID;
export const sessionTitle = (session: Session) =>
  isMain(session) ? MAIN_ROOM_NAME : session.roomId || shortId(session.id);
const title = sessionTitle;

/**
 * Whose accounts work in a session may use besides the asker's. Each person sets it for
 * themselves; nobody can turn it on for another.
 */
const Accounts = ({ session }: { session: Session }) => {
  const who = useIdentity();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const mine = who.id in session.accounts;
  const others = Object.entries(session.accounts).filter(([id]) => id !== who.id);
  const id = `accounts-${session.id}`;
  return (
    <Panel
      title="Whose accounts work here uses"
      description="Work uses the secrets and integrations of whoever asked for it"
    >
      <Stack>
        <Field orientation="horizontal">
          <Switch
            id={id}
            checked={mine}
            disabled={busy}
            onCheckedChange={(next) => {
              setBusy(true);
              setProblem(undefined);
              setAccounts(session.id, next).then(
                () => setBusy(false),
                (error: unknown) => {
                  setBusy(false);
                  setProblem(error instanceof Error ? error.message : 'Could not change it.');
                },
              );
            }}
          />
          <FieldContent>
            <FieldLabel htmlFor={id}>Work others ask for here may use my accounts</FieldLabel>
            <FieldDescription>
              On: when the conversation calls for it (“open it under my account”), a worker in this
              session can use your secrets and your Executor connection, whoever asked. Each use is
              written to the timeline with your name.
            </FieldDescription>
          </FieldContent>
        </Field>
        {problem && <p className="text-destructive text-sm">{problem}</p>}
        {others.length > 0 && (
          <p className="text-muted-foreground text-sm">
            Also allowed by {others.map(([, name]) => name).join(', ')}.
          </p>
        )}
      </Stack>
    </Panel>
  );
};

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
              ['Repository', session.repo ?? '–'],
              [
                'Checkout',
                session.checkoutDir
                  ? `${session.checkoutDir.replace(/^\/data(?=\/)/, '')}${session.checkoutBranch ? ` · ${session.checkoutBranch}` : ''}`
                  : '–',
              ],
              ['Preview', session.previewPort ? `sandbox port ${session.previewPort}` : '–'],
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
        <Accounts session={session} />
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
  const user = useUser();
  // The latest lines to start with; a session that has run for days has more, loaded on request.
  const [limit, setLimit] = useState(LINES_AT_FIRST);
  const [rows] = useQuery(queries.lines({ sessionId: session.id, limit }));
  const visible = useParentTabState()?.isVisible ?? true;
  const earlier = rows.length >= limit && limit < LINES_AT_MOST;
  // Joins, leaves and reopenings are in the Activity tab; here they would only break up what
  // was said.
  const synced = useMemo(
    () => rows.filter((row) => row.kind !== 'note' && row.kind !== 'opened').reverse(),
    [rows],
  );
  // What is on screen has been seen: the sessions list marks only what came after.
  useEffect(() => {
    if (visible) markSeen(session);
  }, [visible, session.id, session.said, session.work?.id, session.work?.state]);
  const live = session.endedAt == null;
  const main = isMain(session);
  /** Only sessions made in a browser can be taken part in from one. */
  const web = session.host === 'web';
  // A session that ended (everyone left it) is opened again by connecting to it. Reading one
  // does not do that: typing or talking in it does.
  const [woke, setWoke] = useState(false);
  const joinable = web && (live || woke);
  // Alone in the room and outside its call, replies are played here. One session is heard at a
  // time: the one whose pane was used last, and none while a call is on, because the call
  // plays its own session's replies wherever you look. A reply to another session on screen
  // is not played; its text is in the transcript, and the pane says that it was not played.
  const call = useCall();
  const focus = useFocus();
  const hears = visible && call.status === 'idle' && focus.sessionId === session.id;
  const room = useRoom(session.id, who, joinable, hears);
  const info = useRoomInfo(session.id);
  const inCall = call.sessionId === session.id && call.status !== 'idle';
  /** Lines typed before the room was connected: sent as soon as it is. */
  const queued = useRef<Array<{ text: string; paths: ReadonlyArray<string> }>>([]);
  useEffect(() => {
    if (room.state !== 'joined') return;
    for (const line of queued.current.splice(0)) room.send(line.text, line.paths);
  }, [room.state]);
  // Images picked, pasted or dropped here go with the next line typed.
  const [drafts, setDrafts] = useState<ReadonlyArray<Draft>>([]);
  const [attachError, setAttachError] = useState<string>();
  const [dropping, setDropping] = useState(false);
  const held = useRef(drafts);
  held.current = drafts;
  useEffect(() => () => discard(held.current), []);
  const attach = (files: File[]) => {
    setAttachError(undefined);
    const left = MAX_ATTACHMENTS - held.current.length;
    if (files.length > left) {
      setAttachError(`A line carries at most ${MAX_ATTACHMENTS} images.`);
    }
    for (const file of files.slice(0, Math.max(0, left))) {
      prepare(file).then(
        (draft) => setDrafts((all) => [...all, draft]),
        (e: unknown) => setAttachError(e instanceof Error ? e.message : String(e)),
      );
    }
  };
  const [previews, setPreviews] = useState<string>();
  useEffect(() => {
    void previewAddress().then(setPreviews);
  }, []);
  const { pending, add } = usePending(session.id, who, synced);
  const lines = useMemo(() => [...synced, ...pending], [synced, pending]);

  // Choosing lines to move to another session: the owner any line, others their own.
  const [choosing, setChoosing] = useState(false);
  const [repoOpen, setRepoOpen] = useState(false);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const selecting = useMemo<Selecting | undefined>(
    () =>
      choosing
        ? {
            selected: chosen,
            toggle: (line) =>
              setChosen((before) => {
                const next = new Set(before);
                if (!next.delete(line.id)) next.add(line.id);
                return next;
              }),
            allowed: (line) =>
              !line.id.startsWith('pending-') &&
              (user.owner || (line.kind === 'utterance' && line.speakerId === who.id)),
          }
        : undefined,
    [choosing, chosen, user.owner, who.id],
  );
  const chosenTimes = useMemo(
    () => synced.filter((line) => chosen.has(line.id)).map((line) => line.t),
    [synced, chosen],
  );

  // What the agent opened for this person, because they asked to see it, opens beside the
  // conversation: a file it showed, the preview, or another session. Only what arrives while
  // the session is on screen, and each thing once.
  const { open } = useWorkspace();
  const since = useRef(Date.now() - 5000);
  const handled = useRef(new Set<string>());
  useEffect(() => {
    for (const row of rows) {
      if (row.t < since.current || handled.current.has(row.id)) continue;
      if (row.kind !== 'files' && row.kind !== 'opened') continue;
      handled.current.add(row.id);
      let what: { paths?: string[]; openFor?: string; what?: string; target?: string };
      try {
        what = JSON.parse(row.text) as typeof what;
      } catch {
        continue;
      }
      if (what.openFor !== who.id) continue;
      const beside = { beside: tabId({ kind: 'session', id: session.id }) };
      if (row.kind === 'files' && what.paths?.[0])
        open({ kind: 'file', path: what.paths[0] }, beside);
      else if (what.what === 'session' && what.target) {
        open({ kind: 'session', id: what.target }, beside);
      } else if (what.what === 'preview') open({ kind: 'preview', id: session.id }, beside);
    }
  }, [rows, who.id, session.id]);
  return (
    // The header's buttons drop their labels when this pane is narrow.
    <Frame
      className={cn('@container', dropping && 'ring-ring ring-2 ring-inset')}
      {...(web
        ? {
            onDragOver: (event: DragEvent<HTMLDivElement>) => {
              if (!event.dataTransfer.types.includes('Files')) return;
              event.preventDefault();
              setDropping(true);
            },
            onDragLeave: (event: DragEvent<HTMLDivElement>) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setDropping(false);
              }
            },
            onDrop: (event: DragEvent<HTMLDivElement>) => {
              setDropping(false);
              const dropped = imagesIn(event.dataTransfer);
              if (!dropped.length) return;
              event.preventDefault();
              attach(dropped);
            },
          }
        : {})}
    >
      <PaneHeader
        title={title(session)}
        description={
          main ? (
            'Always open. Work asked for here gets a session of its own.'
          ) : live || web ? (
            <>
              Started <Ago t={session.startedAt} />
              {session.repo && (
                <>
                  {' · '}
                  <span className="font-mono">{session.repo}</span>
                </>
              )}
              {session.checkoutBranch && (
                <>
                  {' · '}
                  <span className="font-mono">{session.checkoutBranch}</span>
                </>
              )}
            </>
          ) : (
            `${dateTime(session.startedAt)} · ended: ${session.endReason ?? 'unknown'}`
          )
        }
      >
        {!web && (
          <ToneBadge tone={live ? 'live' : 'muted'} className="hidden gap-1.5 @sm:inline-flex">
            <Dot tone={live ? 'live' : 'muted'} pulse={live} />
            {live ? 'live' : 'ended'}
          </ToneBadge>
        )}
        {session.checkoutDir && (
          <Button
            variant="ghost"
            size="sm"
            title={`What the worker has changed${session.checkoutBranch ? ` on ${session.checkoutBranch}` : ''}`}
            onClick={() =>
              open(
                { kind: 'changes', id: session.id },
                { beside: tabId({ kind: 'session', id: session.id }) },
              )
            }
          >
            <FileDiff />
            <span className="sr-only @xl:not-sr-only">Changes</span>
          </Button>
        )}
        {session.previewPort != null && previews && (
          <Button variant="ghost" size="sm" asChild>
            <a
              href={previewOf(previews, session.id)}
              target="_blank"
              rel="noopener"
              title={`Open the server the worker is showing (port ${session.previewPort} in the sandbox)`}
            >
              <MonitorPlay />
              <span className="sr-only @xl:not-sr-only">Preview</span>
            </a>
          </Button>
        )}
        {joinable && visible && !hears && !inCall && (
          <Tooltip>
            <TooltipTrigger asChild>
              <ToneBadge tone={room.missed ? 'warn' : 'muted'} className="gap-1.5">
                <VolumeX className="size-3.5" />
                <span className="sr-only @md:not-sr-only">
                  {room.missed ? 'Reply not played' : 'Silent'}
                </span>
              </ToneBadge>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-64">
              {call.status !== 'idle'
                ? 'You are in a voice call in another session, so replies here are shown and not played.'
                : 'One session is played at a time: the one you used last. Replies here are shown and not played. Click in this session to hear it.'}
            </TooltipContent>
          </Tooltip>
        )}
        {Object.keys(session.accounts).length > 0 && (
          <Tooltip>
            <TooltipTrigger asChild>
              <ToneBadge tone="warn" className="gap-1.5">
                <KeyRound className="size-3.5" />
                <span className="sr-only @md:not-sr-only">
                  {Object.values(session.accounts).join(', ')}
                </span>
              </ToneBadge>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-64">
              Work anyone asks for here may use the accounts of{' '}
              {Object.values(session.accounts).join(', ')}: their secrets and their Executor
              connection. Each person turns this on and off for themselves, in the menu next to
              this.
            </TooltipContent>
          </Tooltip>
        )}
        {(web || !main) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="relative size-8"
                aria-label="More for this session: move lines, repository, accounts, archive"
              >
                <Ellipsis />
                <span
                  className="absolute top-1/2 left-1/2 size-[max(100%,3rem)] -translate-1/2 pointer-fine:hidden"
                  aria-hidden="true"
                />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              {web && (
                <DropdownMenuItem
                  onSelect={() => {
                    setChoosing((on) => !on);
                    setChosen(new Set());
                  }}
                >
                  <ListChecks />
                  {choosing ? 'Stop choosing lines' : 'Choose lines to move…'}
                </DropdownMenuItem>
              )}
              {!main && (
                <DropdownMenuItem onSelect={() => setRepoOpen(true)}>
                  <FolderGit2 />
                  {session.repo ? 'Change the repository…' : 'Set a repository…'}
                </DropdownMenuItem>
              )}
              <DropdownMenuCheckboxItem
                checked={who.id in session.accounts}
                onCheckedChange={(next) => void setAccounts(session.id, next).catch(() => {})}
              >
                Let work others ask for here use my accounts
              </DropdownMenuCheckboxItem>
              {!main && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() =>
                      void setArchived(session.id, !session.archivedAt).catch(() => {})
                    }
                  >
                    {session.archivedAt ? <ArchiveRestore /> : <Archive />}
                    {session.archivedAt ? 'Open this session again' : 'Archive this session'}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {!main && <RepoDialog session={session} open={repoOpen} onOpenChange={setRepoOpen} />}
        {web && (
          <>
            {joinable ? (
              <Callers sessionId={session.id} />
            ) : (
              <CallerNames callers={session.callers} />
            )}
            <CallControls sessionId={session.id} />
          </>
        )}
      </PaneHeader>
      {call.error && call.sessionId === undefined && web && (
        <p className="text-stop shrink-0 border-b px-4 py-2 text-sm">{call.error}</p>
      )}
      {choosing && (
        <MoveBar
          from={session.id}
          ts={chosenTimes}
          onDone={(to) => {
            setChoosing(false);
            setChosen(new Set());
            if (to)
              open(
                { kind: 'session', id: to },
                { beside: tabId({ kind: 'session', id: session.id }) },
              );
          }}
        />
      )}
      {earlier && (
        <div className="text-muted-foreground flex shrink-0 items-center justify-between gap-3 border-b px-4 py-1.5 text-xs">
          <span>Showing the latest {limit.toLocaleString()} lines of this session.</span>
          <Button
            variant="ghost"
            size="sm"
            className="h-7"
            onClick={() => setLimit((n) => Math.min(n + LINES_MORE, LINES_AT_MOST))}
          >
            Show earlier lines
          </Button>
        </div>
      )}
      {lines.length ? (
        <Transcript
          lines={lines}
          agent={runtime?.agent ?? 'Agent'}
          speaking={session.speaking}
          selecting={selecting}
        />
      ) : (
        <Blank icon={MessagesSquare} title="Nothing said yet" className="flex-1">
          {web &&
            (main
              ? 'This is where people land. Type or talk here; work you ask for is done in a session of its own, listed under Sessions.'
              : 'Type a message, or talk here. Replies are spoken and shown as text.')}
        </Blank>
      )}
      {joinable && info.people > 1 && !inCall && (
        <p className="text-muted-foreground shrink-0 border-t px-4 py-2 text-xs">
          {info.people} people have this session open, so replies are spoken in the voice call only.{' '}
          {info.voice.length ? 'Join it' : 'Start one'} to hear them; they still appear here as
          text.
        </p>
      )}
      {web && (
        <Composer
          state={joinable ? room.state : 'joined'}
          name={who.name}
          replying={session.speaking != null}
          onInterrupt={room.interrupt}
          images={drafts}
          error={attachError}
          onImages={attach}
          onRemoveImage={(id) =>
            setDrafts((all) => {
              discard(all.filter((d) => d.id === id));
              return all.filter((d) => d.id !== id);
            })
          }
          onSend={(text) => {
            const deliver = (paths: ReadonlyArray<string>) => {
              // What the transcript will show for a line of images alone.
              const shown = text || imagesOnly(paths.length);
              if (room.state === 'joined' && room.send(text, paths)) {
                add(shown);
                return true;
              }
              // Not connected yet (the session had ended): it is sent once the room is open.
              unlockAudio();
              queued.current.push({ text, paths });
              setWoke(true);
              add(shown);
              return true;
            };
            if (drafts.length === 0) return deliver([]);
            const sending = drafts;
            setAttachError(undefined);
            return upload(session.id, sending).then(
              (paths) => {
                discard(sending);
                setDrafts((all) => all.filter((d) => !sending.includes(d)));
                return deliver(paths);
              },
              (e: unknown) => {
                setAttachError(
                  `The images could not be uploaded: ${e instanceof Error ? e.message : String(e)}`,
                );
                return false;
              },
            );
          }}
        />
      )}
      {!web && !live && (
        <div className="flex shrink-0 items-center border-t p-4">
          <p className="text-muted-foreground text-sm">
            This session ended when the call did. A new call starts a new session.
          </p>
        </div>
      )}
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
