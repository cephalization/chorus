import { emptyState, reduce, type Info, type OpsState, type Session } from '@teno/ops/state';
import { Archive, MessagesSquare } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Avatar, Dot, Empty, KeyValue, PageHeader } from '@/components/common';
import { Transcript } from '@/components/transcript';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ago, dateTime, duration } from '@/lib/format';
import { getJson, href } from '@/lib/store';
import { cn } from '@/lib/utils';

type FileInfo = { path: string; size: number; mtime: number };
type Archived = { id: string; mtime: number; size: number };

const idOf = (path: string) => path.replace(/^conversations\//, '').replace(/\.jsonl$/, '');

/** Fold a conversation file with the same reducer the live state uses. */
const fromJsonl = (id: string, content: string): Session | undefined => {
  const state = emptyState({} as Info, 0);
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    try {
      reduce(state, { type: 'feed', conversationId: id, event: JSON.parse(line) });
    } catch {
      // A half-written last line: skip it.
    }
  }
  return state.sessions[id];
};

const SessionDetail = ({
  session,
  agent,
  now,
  archived,
}: {
  session: Session;
  agent: string;
  now: number;
  archived: boolean;
}) => {
  const live = session.endedAt === undefined && !archived;
  const gates = session.lines.flatMap((l) =>
    l.kind === 'utterance' ? l.gates.filter((g) => g.gate === 'turn') : [],
  );
  const by = (d: string) => gates.filter((g) => g.decision === d).length;
  return (
    <div className="grid min-h-0 flex-1 gap-4 p-6 xl:grid-cols-[1fr_18rem]">
      <Card className="min-h-0">
        <CardHeader className="border-b pb-3">
          <Dot tone={live ? 'live' : 'muted'} pulse={live} />
          <span className="truncate text-sm font-medium">{session.roomId || session.id}</span>
          {live ? (
            <Badge variant="live">live</Badge>
          ) : (
            <Badge variant="muted">{archived ? 'from disk' : `ended · ${session.endReason}`}</Badge>
          )}
          <span className="text-muted-foreground ml-auto text-[11px]">
            Select “why” on a line to see how the gate judged it
          </span>
        </CardHeader>
        <CardContent className="min-h-0 flex-1 pt-4">
          <Transcript
            session={session}
            agent={agent}
            className="h-full max-h-[calc(100vh-13rem)]"
          />
        </CardContent>
      </Card>
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>Session</CardTitle>
          </CardHeader>
          <CardContent>
            <KeyValue
              rows={[
                ['Host', session.host || '–'],
                ['Room', session.roomId || '–'],
                ...(session.spaceId ? ([['Space', session.spaceId]] as const) : []),
                ['Started', dateTime(session.startedAt)],
                [
                  'Duration',
                  duration(
                    (session.endedAt ?? (archived ? session.lastActivity : now)) -
                      session.startedAt,
                  ),
                ],
                ['Lines heard', session.utterances],
                ['Replies', session.said],
                ['Id', session.id],
              ]}
            />
          </CardContent>
        </Card>
        {!archived && (
          <Card>
            <CardHeader>
              <CardTitle>Gate decisions</CardTitle>
            </CardHeader>
            <CardContent>
              {gates.length ? (
                <>
                  <div className="bg-muted flex h-2 overflow-hidden rounded-full">
                    <span className="bg-live" style={{ flex: by('reply') }} />
                    <span className="bg-warn" style={{ flex: by('maybe') }} />
                    <span className="bg-muted-foreground/40" style={{ flex: by('ignore') }} />
                  </div>
                  <div className="text-muted-foreground tnum mt-2 flex justify-between text-[11px]">
                    <span>{by('reply')} reply</span>
                    <span>{by('maybe')} maybe</span>
                    <span>{by('ignore')} ignore</span>
                  </div>
                </>
              ) : (
                <p className="text-muted-foreground text-xs">No lines judged yet.</p>
              )}
            </CardContent>
          </Card>
        )}
        <Card>
          <CardHeader>
            <CardTitle>In the room</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {Object.values(session.participants).length ? (
              Object.entries(session.participants).map(([id, name]) => (
                <div key={id} className="flex items-center gap-2 text-xs">
                  <Avatar name={name} /> {name}
                </div>
              ))
            ) : (
              <p className="text-muted-foreground text-xs">
                {live ? 'Nobody yet.' : 'Everyone has left.'}
              </p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
};

export const Sessions = ({
  state,
  now,
  selected,
}: {
  state: OpsState;
  now: number;
  selected?: string;
}) => {
  const [archive, setArchive] = useState<Archived[]>([]);
  const [loaded, setLoaded] = useState<Session | undefined>();

  useEffect(() => {
    getJson<FileInfo[]>('/api/files')
      .then((files) =>
        setArchive(
          files
            .filter((f) => /^conversations\/[^/]+\.jsonl$/.test(f.path))
            .map((f) => ({ id: idOf(f.path), mtime: f.mtime, size: f.size }))
            .sort((a, b) => b.mtime - a.mtime),
        ),
      )
      .catch(() => setArchive([]));
  }, [state.fsVersion, Object.keys(state.sessions).length]);

  const inMemory = Object.values(state.sessions).sort(
    (a, b) =>
      Number(a.endedAt !== undefined) - Number(b.endedAt !== undefined) ||
      b.lastActivity - a.lastActivity,
  );
  const known = new Set(inMemory.map((s) => s.id));
  const older = archive.filter((a) => !known.has(a.id));
  const current = selected ?? inMemory[0]?.id ?? older[0]?.id;
  const live = current ? state.sessions[current] : undefined;

  useEffect(() => {
    setLoaded(undefined);
    if (!current || live) return;
    let stale = false;
    getJson<{ content: string }>(
      `/api/file?path=${encodeURIComponent(`conversations/${current}.jsonl`)}`,
    )
      .then((file) => !stale && setLoaded(fromJsonl(current, file.content)))
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [current, live !== undefined]);

  const session = live ?? loaded;
  const item = (id: string, title: string, sub: string, isLive: boolean) => (
    <a
      key={id}
      href={href('sessions', id)}
      className={cn(
        'hover:bg-accent/60 flex items-center gap-2.5 rounded-lg px-2.5 py-2',
        id === current && 'bg-accent',
      )}
    >
      <Dot tone={isLive ? 'live' : 'muted'} pulse={isLive} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-medium">{title}</div>
        <div className="text-muted-foreground tnum truncate text-[11px]">{sub}</div>
      </div>
    </a>
  );

  return (
    <>
      <PageHeader
        title="Sessions"
        description="Every conversation the agent has been part of, live and on disk"
      />
      <div className="flex min-h-0 flex-1">
        <aside className="w-64 shrink-0 space-y-4 overflow-y-auto border-r p-3">
          <div>
            <div className="text-muted-foreground px-2.5 pb-1 text-[11px] font-medium">
              Since boot
            </div>
            {inMemory.length ? (
              inMemory.map((s) =>
                item(
                  s.id,
                  s.roomId || s.id,
                  s.endedAt === undefined
                    ? `live · ${duration(now - s.startedAt)} · ${s.utterances} lines`
                    : `ended ${ago(s.endedAt, now)} · ${s.utterances} lines`,
                  s.endedAt === undefined,
                ),
              )
            ) : (
              <p className="text-muted-foreground px-2.5 py-1 text-xs">None yet.</p>
            )}
          </div>
          {older.length > 0 && (
            <div>
              <div className="text-muted-foreground flex items-center gap-1 px-2.5 pb-1 text-[11px] font-medium">
                <Archive className="size-3" /> On disk
              </div>
              {older.map((a) => item(a.id, a.id, dateTime(a.mtime), false))}
            </div>
          )}
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          {session ? (
            <SessionDetail session={session} agent={state.info.agent} now={now} archived={!live} />
          ) : (
            <Empty
              icon={MessagesSquare}
              title={current ? 'Loading conversation…' : 'No conversations yet'}
              className="flex-1"
            >
              {!current && 'Conversations appear here once the agent joins a room.'}
            </Empty>
          )}
        </div>
      </div>
    </>
  );
};
