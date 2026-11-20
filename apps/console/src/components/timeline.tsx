import type { TimelineEvent } from '@teno/ops/state';
import {
  AudioLines,
  Bot,
  CircleSlash,
  DoorOpen,
  Ear,
  Filter,
  MessageSquare,
  Terminal,
  UserMinus,
  UserPlus,
  Volume2,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { DecisionBadge } from '@/components/gates';
import { Badge } from '@/components/ui/badge';
import { clock, ms } from '@/lib/format';
import { cn } from '@/lib/utils';

type Row = { icon: LucideIcon; tone?: string; title: ReactNode; detail?: ReactNode };

const quote = (text: string) => <span className="text-foreground">“{text}”</span>;

/** One line per event. Returns undefined for events that would only be noise here. */
const describe = (e: TimelineEvent, agent: string): Row | undefined => {
  switch (e.type) {
    case 'feed': {
      const ev = e.event;
      switch (ev.type) {
        case 'session_started':
          return {
            icon: DoorOpen,
            tone: 'text-live',
            title: 'Session started',
            detail: `${ev.host} · ${ev.roomId}`,
          };
        case 'session_ended':
          return { icon: DoorOpen, title: 'Session ended', detail: ev.reason };
        case 'participant_joined':
          return { icon: UserPlus, title: `${ev.name} joined` };
        case 'participant_left':
          return { icon: UserMinus, title: `${ev.name} left` };
        case 'utterance':
          return { icon: Ear, title: ev.speaker, detail: quote(ev.text) };
        case 'said':
          return {
            icon: Volume2,
            tone: 'text-primary',
            title: (
              <>
                {agent} said {ev.interrupted && <Badge variant="stop">cut off</Badge>}
              </>
            ),
            detail: quote(ev.text),
          };
      }
      return undefined;
    }
    case 'gate':
      return {
        icon: Filter,
        title: (
          <>
            <DecisionBadge gate={e} />{' '}
            <span className="text-muted-foreground tnum">{ms(e.ms)}</span>
          </>
        ),
        detail: (
          <>
            {e.speaker}: {quote(e.text)}
          </>
        ),
      };
    case 'agent_wake':
      return {
        icon: Bot,
        tone: 'text-info',
        title: `${e.agent} woke`,
        detail: e.message.split('\n')[0],
      };
    case 'agent_tool_call': {
      const params = e.params as { command?: string; text?: string; summary?: string } | null;
      return {
        icon: e.name === 'bash' ? Terminal : MessageSquare,
        title: (
          <>
            {e.agent} <span className="font-mono">{e.name}</span>
          </>
        ),
        detail: (
          <span className={cn(e.name === 'bash' && 'font-mono')}>
            {params?.command ?? params?.text ?? params?.summary ?? ''}
          </span>
        ),
      };
    }
    case 'agent_done':
      if (e.outcome === 'done') return undefined;
      return {
        icon: CircleSlash,
        tone: e.outcome === 'failed' ? 'text-stop' : 'text-warn',
        title: `${e.agent} ${e.outcome}`,
        detail: e.error ?? ms(e.ms),
      };
    case 'noise':
      return { icon: AudioLines, title: 'Dropped audio', detail: e.reason };
    default:
      return undefined;
  }
};

export const Timeline = ({
  events,
  agent,
  limit = 80,
}: {
  events: ReadonlyArray<TimelineEvent>;
  agent: string;
  limit?: number;
}) => {
  const rows: Array<Row & { t: number; key: number }> = [];
  for (let i = events.length - 1; i >= 0 && rows.length < limit; i--) {
    const e = events[i]!;
    const row = describe(e, agent);
    if (row) rows.push({ ...row, t: e.type === 'feed' ? e.event.t : e.t, key: i });
  }
  if (!rows.length) {
    return (
      <p className="text-muted-foreground py-8 text-center text-xs">Nothing has happened yet.</p>
    );
  }
  return (
    <ol className="divide-border/60 divide-y">
      {rows.map(({ icon: Icon, tone, title, detail, t, key }) => (
        <li key={`${t}-${key}`} className="flex items-start gap-2.5 py-1.5 text-xs">
          <span className="text-muted-foreground tnum w-14 shrink-0 pt-px font-mono text-[11px]">
            {clock(t)}
          </span>
          <Icon className={cn('mt-0.5 size-3.5 shrink-0', tone ?? 'text-muted-foreground')} />
          <div className="min-w-0 flex-1">
            <span className="mr-2 inline-flex items-center gap-1.5 font-medium">{title}</span>
            {detail && <span className="text-muted-foreground">{detail}</span>}
          </div>
        </li>
      ))}
    </ol>
  );
};
