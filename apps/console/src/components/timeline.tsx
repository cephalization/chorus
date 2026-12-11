import {
  Bot,
  DoorOpen,
  Ear,
  GitBranch,
  KeyRound,
  ListFilter,
  Mic,
  Pencil,
  Play,
  Plug,
  Split,
  Square,
  Volume2,
  VolumeX,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { DecisionBadge, type Tone } from '@/components/status';
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table';
import { clock, ms } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { TimelineData } from '@chorus/ops/rows';
import type { TimelineEvent } from '@/zero/schema';

const TONE: Record<Tone, string> = {
  live: 'text-live',
  warn: 'text-warn',
  stop: 'text-stop',
  info: 'text-info',
  muted: 'text-muted-foreground',
};

const quote = (text: string) => <span className="text-foreground">“{text}”</span>;

/** One line of meaning per event: who did what. */
const describe = (row: TimelineEvent): [LucideIcon, Tone, ReactNode] => {
  const e = row.data as unknown as TimelineData;
  switch (e.type) {
    case 'feed': {
      const f = e.event;
      switch (f.type) {
        case 'session_started':
          return [
            Play,
            'live',
            <>
              Session started in {f.roomId} ({f.host})
            </>,
          ];
        case 'session_ended':
          return [Square, 'muted', <>Session ended: {f.reason}</>];
        case 'participant_joined':
          return [DoorOpen, 'muted', <>{f.name} joined</>];
        case 'participant_left':
          return [DoorOpen, 'muted', <>{f.name} left</>];
        case 'interrupt':
          return [Square, 'warn', <>{f.name} stopped the reply</>];
        case 'repo':
          return [
            DoorOpen,
            'muted',
            f.repo ? (
              <>
                {f.by ?? 'Someone'} set the repository to {f.repo}
              </>
            ) : (
              <>{f.by ?? 'Someone'} removed the repository</>
            ),
          ];
        case 'checkout':
          return [
            GitBranch,
            'muted',
            <>
              The worker is working in {f.dir.replace(/^\/data(?=\/)/, '')}
              {f.branch ? ` on branch ${f.branch}` : ''}
            </>,
          ];
        case 'edited':
          return [
            Pencil,
            'info',
            <>
              {f.by} edited {f.path} in the console
            </>,
          ];
        case 'utterance':
          return [
            Ear,
            'info',
            <>
              {f.speaker}: {quote(f.text)}
            </>,
          ];
        case 'said':
          return [
            Volume2,
            'live',
            <>
              Said {quote(f.text)}
              {f.interrupted ? ' (interrupted)' : ''}
            </>,
          ];
        case 'work':
          return [
            Bot,
            f.state === 'failed' ? 'stop' : 'info',
            <>
              Work {f.state}
              {f.text || f.ask ? <>: {quote(f.text ?? f.ask ?? '')}</> : null}
            </>,
          ];
        case 'routed':
          return [
            Split,
            'muted',
            <>
              {f.why === 'lookup'
                ? 'A lookup stays in the main room'
                : f.why === 'new'
                  ? 'Long work gets a new session'
                  : f.why === 'promoted'
                    ? 'A lookup ran long and was given a session'
                    : f.why === 'reference'
                      ? 'Work goes to the session whose pull request, issue or branch it names'
                      : 'Work goes to the session it continues'}
              : {quote(f.ask)}
              {f.own !== undefined || f.about !== undefined
                ? ` (${[
                    f.own !== undefined ? `long work ${f.own.toFixed(2)}` : '',
                    f.about !== undefined ? `best session match ${f.about.toFixed(2)}` : '',
                  ]
                    .filter(Boolean)
                    .join(', ')})`
                : ''}
            </>,
          ];
        case 'session_opened':
          return [DoorOpen, 'info', <>The agent opened the session {quote(f.title)}</>];
        case 'session_titled':
          return [DoorOpen, 'muted', <>The session was titled {quote(f.title)}</>];
        case 'session_shown':
          return [DoorOpen, 'muted', <>The agent showed the session {quote(f.title)}</>];
        case 'secret_used':
          return [
            KeyRound,
            'warn',
            <>
              A command by {f.agent} was given {f.names.length === 1 ? 'the secret' : 'the secrets'}{' '}
              {f.names.join(', ')}
            </>,
          ];
        case 'integration_used':
          return [
            Plug,
            f.ok ? 'info' : 'warn',
            <>
              {f.agent} {f.what === 'program' ? 'ran a program in Executor' : <>called {f.what}</>}{' '}
              as {f.by}
              {f.ok ? '' : ', which failed'}
            </>,
          ];
        case 'accounts':
          return [
            KeyRound,
            'warn',
            <>
              {f.by} {f.allowed ? 'allowed' : 'stopped allowing'} their accounts for work in this
              session ({f.how === 'said' ? 'by saying so' : 'in the console'})
            </>,
          ];
        case 'archived':
          return [DoorOpen, 'muted', <>The session was archived</>];
        case 'reopened':
          return [DoorOpen, 'muted', <>The session was opened again</>];
        case 'moved':
          return [DoorOpen, 'muted', <>{f.ts.length} lines were moved to another session</>];
        case 'move_prompt':
          return [DoorOpen, 'muted', <>A move to {quote(f.title)} was offered</>];
        case 'move_taken':
          return [
            DoorOpen,
            'muted',
            <>
              {f.by} moved to {quote(f.title)}
            </>,
          ];
      }
      return [Ear, 'muted', null];
    }
    case 'classification':
      return [
        ListFilter,
        'muted',
        <span className="inline-flex flex-wrap items-center gap-2">
          <DecisionBadge decision={e.decision} />
          <span>
            {e.classifier === 'turn' ? 'reply' : 'interruption'} classifier, {ms(e.ms)}
          </span>
        </span>,
      ];
    case 'agent_turn_started':
      return [
        Bot,
        'info',
        <>
          {e.agent} turn started: {e.message.split('\n')[0]}
        </>,
      ];
    case 'agent_tool_call':
      return [
        Wrench,
        'info',
        <>
          {e.agent} tool call: {e.name}
        </>,
      ];
    case 'agent_tool_result':
      return [
        Wrench,
        e.failed ? 'stop' : 'muted',
        <>
          {e.name} {e.failed ? 'failed' : 'result'}
        </>,
      ];
    case 'agent_stopped':
      return [Bot, 'muted', <>{e.agent} was stopped after going unused</>];
    case 'agent_done':
      return [
        Bot,
        e.outcome === 'failed' ? 'stop' : e.outcome === 'interrupted' ? 'warn' : 'muted',
        <>
          {e.agent} turn {e.outcome === 'done' ? 'finished' : e.outcome}, {ms(e.ms)}
          {e.error ? `: ${e.error}` : ''}
        </>,
      ];
    case 'speech':
      return [
        e.kind === 'stt' ? Mic : Volume2,
        e.ok ? 'muted' : 'stop',
        <>
          {e.kind === 'stt' ? 'Transcribed' : 'Synthesised'} in {ms(e.ms)}
          {e.ok ? '' : ' (failed)'}
        </>,
      ];
    case 'speaking':
      return [Volume2, 'live', <>Playing {quote(e.text)}</>];
    case 'noise':
      return [VolumeX, 'muted', <>Clip discarded: {e.reason}</>];
    case 'models':
      return [
        Bot,
        'info',
        <>
          Models: speaker {e.speaker}, worker {e.worker}
        </>,
      ];
  }
};

export const Timeline = ({ events }: { events: ReadonlyArray<TimelineEvent> }) => (
  <Table className="table-fixed">
    <TableBody>
      {events.map((row) => {
        const [Icon, tone, text] = describe(row);
        return (
          <TableRow key={row.id}>
            <TableCell className="text-muted-foreground w-20 pl-4 font-mono text-xs tabular-nums">
              {clock(row.t)}
            </TableCell>
            <TableCell className="w-8 px-0">
              <Icon className={cn('size-4', TONE[tone])} />
            </TableCell>
            <TableCell className="text-muted-foreground truncate pr-4">{text}</TableCell>
          </TableRow>
        );
      })}
    </TableBody>
  </Table>
);
