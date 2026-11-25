/** Rows of a transcript that are not something said: work in progress, and sessions opened for work. */
import type { WorkLine } from '@chorus/ops/rows';
import { useQuery } from '@rocicorp/zero/react';
import { ArrowRightLeft, ChevronRight, Hammer, MessagesSquare, PanelRightOpen } from 'lucide-react';
import { useMemo } from 'react';
import { CallerNames } from '@/components/call';
import { Dot, ToneBadge, type Tone } from '@/components/status';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { clock, compact } from '@/lib/format';
import { Elapsed } from '@/lib/time';
import { useWorkspace } from '@/workspace/store';
import { tabId } from '@/workspace/tabs';
import { queries } from '@/zero/queries';
import type { Line } from '@/zero/schema';

const STATE: Record<WorkLine['state'], [Tone, string]> = {
  working: ['info', 'working'],
  finished: ['live', 'finished'],
  failed: ['stop', 'failed'],
};

const parse = <T,>(text: string): T | undefined => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
};

/**
 * One piece of work by a worker. While it runs the row shows the latest step, the time taken
 * and the tokens used, and changes in place; afterwards it stays as the record of that work.
 */
export const WorkRow = ({ line }: { line: Line }) => {
  const { open } = useWorkspace();
  const work = useMemo(() => parse<WorkLine>(line.text), [line.text]);
  if (!work) return null;
  const [tone, label] = STATE[work.state];
  const running = work.state === 'working';
  const latest = work.result ?? work.steps.at(-1)?.text;
  const beside = { beside: tabId({ kind: 'session', id: line.sessionId }) };
  return (
    <div className="flex gap-3 px-4 py-2">
      <Avatar className="size-7">
        <AvatarFallback className="bg-muted text-muted-foreground text-xs">
          <Hammer className="size-3.5" />
        </AvatarFallback>
      </Avatar>
      <Collapsible className="bg-muted/40 min-w-0 flex-1 rounded-md border">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 pt-2">
          <ToneBadge tone={tone} className="gap-1.5">
            <Dot tone={tone} pulse={running} />
            {label}
          </ToneBadge>
          <span className="text-muted-foreground font-mono text-xs tabular-nums">
            <Elapsed since={work.startedAt} until={work.endedAt} />
          </span>
          {work.tokens > 0 && (
            <span className="text-muted-foreground text-xs tabular-nums">
              {compact(work.tokens)} tokens
            </span>
          )}
          {work.told > 0 && (
            <span
              className="text-muted-foreground text-xs"
              title="Lines said here while the worker was busy, which it was given"
            >
              {work.told} {work.told === 1 ? 'line' : 'lines'} passed on
            </span>
          )}
          <span className="flex-1" />
          {work.worker && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => open({ kind: 'agent', name: work.worker! }, beside)}
            >
              <PanelRightOpen />
              Activity
            </Button>
          )}
        </div>
        <p className="px-3 pt-1 text-sm leading-relaxed wrap-anywhere">
          <span className="text-muted-foreground">
            {work.by ? `${work.by} asked: ` : 'Asked: '}
          </span>
          {work.ask}
        </p>
        {latest && (
          <p className="text-muted-foreground px-3 pt-1 text-sm leading-relaxed wrap-anywhere">
            {running ? 'Now: ' : 'Result: '}
            <span className="text-foreground">{latest}</span>
          </p>
        )}
        {work.steps.length > 0 ? (
          <>
            <CollapsibleTrigger className="text-muted-foreground hover:text-foreground group flex items-center gap-1 px-3 py-2 text-xs">
              <ChevronRight className="size-3 transition-transform group-data-[state=open]:rotate-90" />
              {work.steps.length} {work.steps.length === 1 ? 'step' : 'steps'}
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ol className="border-t px-3 py-2 text-sm">
                {work.steps.map((step, i) => (
                  <li key={i} className="flex gap-3 py-0.5">
                    <span className="text-muted-foreground shrink-0 font-mono text-xs leading-6 tabular-nums">
                      {clock(step.t)}
                    </span>
                    <span className="min-w-0 leading-6 wrap-anywhere">{step.text}</span>
                  </li>
                ))}
              </ol>
            </CollapsibleContent>
          </>
        ) : (
          <div className="h-2" />
        )}
      </Collapsible>
    </div>
  );
};

/**
 * A session the agent opened for work asked for here. The card follows the session: its state
 * and the latest word on its work change in place, and nothing about it is spoken here.
 */
export const SessionCard = ({ line }: { line: Line }) => {
  const { open } = useWorkspace();
  const card = useMemo(() => parse<{ sessionId: string; title: string }>(line.text), [line.text]);
  const [session] = useQuery(queries.sessions.byId({ id: card?.sessionId ?? '' }));
  if (!card) return null;
  const work = session?.work;
  const [tone, label] = work ? STATE[work.state] : (['muted', 'open'] as [Tone, string]);
  return (
    <div className="flex gap-3 px-4 py-2">
      <Avatar className="size-7">
        <AvatarFallback className="bg-muted text-muted-foreground text-xs">
          <ArrowRightLeft className="size-3.5" />
        </AvatarFallback>
      </Avatar>
      <button
        type="button"
        onClick={() =>
          open(
            { kind: 'session', id: card.sessionId },
            { beside: tabId({ kind: 'session', id: line.sessionId }) },
          )
        }
        className="bg-muted/40 hover:border-ring focus-visible:ring-ring/50 min-w-0 flex-1 rounded-md border px-3 py-2 text-left outline-none focus-visible:ring-[3px]"
      >
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <MessagesSquare className="text-muted-foreground size-4 shrink-0" />
          <span className="min-w-0 truncate text-sm font-medium">
            {session?.roomId || card.title}
          </span>
          <ToneBadge tone={tone} className="gap-1.5">
            <Dot tone={tone} pulse={work?.state === 'working'} />
            {session?.archivedAt ? 'archived' : label}
          </ToneBadge>
          {session?.repo && (
            <span className="text-muted-foreground font-mono text-xs">{session.repo}</span>
          )}
          {session && <CallerNames callers={session.callers} />}
          <span className="flex-1" />
          <span className="text-muted-foreground font-mono text-xs tabular-nums">
            {clock(line.t)}
          </span>
        </span>
        <span className="text-muted-foreground mt-1 block text-sm leading-relaxed wrap-anywhere">
          {work?.text
            ? work.text
            : 'A session was opened for this work. Open it to follow along or to talk there.'}
        </span>
      </button>
    </div>
  );
};

/** Where lines were before they were moved to another session. */
export const MovedMarker = ({ line }: { line: Line }) => {
  const { open } = useWorkspace();
  const moved = useMemo(
    () => parse<{ to: string; count: number; by?: string }>(line.text),
    [line.text],
  );
  const [session] = useQuery(queries.sessions.byId({ id: moved?.to ?? '' }));
  if (!moved) return null;
  return (
    <div className="text-muted-foreground flex items-center gap-2 px-4 py-1.5 pl-14 text-xs">
      <ArrowRightLeft className="size-3.5 shrink-0" />
      <span>
        {moved.count} {moved.count === 1 ? 'line was' : 'lines were'} moved
        {moved.by ? ` by ${moved.by}` : ''} to
      </span>
      <button
        type="button"
        className="text-foreground hover:underline"
        onClick={() =>
          open(
            { kind: 'session', id: moved.to },
            { beside: tabId({ kind: 'session', id: line.sessionId }) },
          )
        }
      >
        {session?.roomId || 'another session'}
      </button>
    </div>
  );
};
