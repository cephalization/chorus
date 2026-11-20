import type { Line, Session } from '@teno/ops/state';
import { ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { VoiceBars } from '@/components/charts';
import { Avatar } from '@/components/common';
import { DecisionBadge, VerdictBars } from '@/components/gates';
import { Badge } from '@/components/ui/badge';
import { clock, ms } from '@/lib/format';
import { cn } from '@/lib/utils';

const Utterance = ({
  line,
  compact,
}: {
  line: Extract<Line, { kind: 'utterance' }>;
  compact?: boolean;
}) => {
  const [open, setOpen] = useState(false);
  const turn = line.gates.findLast((g) => g.gate === 'turn');
  const overlap = line.gates.find((g) => g.gate === 'overlap');
  const expandable = !compact && line.gates.length > 0;
  return (
    <div className="animate-rise flex gap-2.5">
      <Avatar name={line.speaker} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="text-xs font-medium">{line.speaker}</span>
          <span className="text-muted-foreground tnum text-[11px]">{clock(line.t)}</span>
          {overlap && <DecisionBadge gate={overlap} />}
          {turn && <DecisionBadge gate={turn} />}
          {expandable && (
            <button
              type="button"
              onClick={() => setOpen(!open)}
              className="text-muted-foreground hover:text-foreground inline-flex items-center text-[11px] outline-none focus-visible:underline"
              aria-expanded={open}
            >
              <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />
              why
            </button>
          )}
        </div>
        <p className="text-[13px] leading-relaxed">{line.text}</p>
        {open && (
          <div className="bg-muted/50 mt-1.5 mb-1 space-y-3 rounded-lg border p-3">
            {line.gates.map((gate, i) => (
              <div key={i}>
                <div className="text-muted-foreground mb-1.5 flex items-center gap-2 text-[11px]">
                  <span className="font-medium">
                    {gate.gate === 'turn' ? 'Turn gate' : 'Overlap gate'}
                  </span>
                  <span className="tnum">{ms(gate.ms)}</span>
                  <span>voiced {ms(line.voicedMs)}</span>
                </div>
                <VerdictBars verdict={gate.verdict} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

const Said = ({ line, agent }: { line: Extract<Line, { kind: 'said' }>; agent: string }) => (
  <div className="animate-rise flex gap-2.5">
    <Avatar name={agent} agent className="mt-0.5" />
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-2">
        <span className="text-primary text-xs font-medium">{agent}</span>
        <span className="text-muted-foreground tnum text-[11px]">{clock(line.t)}</span>
        {line.interrupted && <Badge variant="stop">cut off</Badge>}
      </div>
      <p className="text-[13px] leading-relaxed">{line.text}</p>
    </div>
  </div>
);

/** A session's lines as a conversation. Stays pinned to the newest line unless you scroll up. */
export const Transcript = ({
  session,
  agent,
  limit,
  compact,
  className,
}: {
  session: Session;
  agent: string;
  /** Show only the last N lines. */
  limit?: number;
  compact?: boolean;
  className?: string;
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lines = limit ? session.lines.slice(-limit) : session.lines;
  const count = session.lines.length;
  useEffect(() => {
    const el = ref.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [count, session.speaking]);
  return (
    <div
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
      className={cn('space-y-3 overflow-y-auto', className)}
    >
      {lines.map((line, i) =>
        line.kind === 'utterance' ? (
          <Utterance key={`${line.t}-${i}`} line={line} compact={compact} />
        ) : line.kind === 'said' ? (
          <Said key={`${line.t}-${i}`} line={line} agent={agent} />
        ) : (
          <div
            key={`${line.t}-${i}`}
            className="text-muted-foreground flex items-center gap-2 text-[11px]"
          >
            <span className="bg-border h-px flex-1" />
            {line.text} · {clock(line.t)}
            <span className="bg-border h-px flex-1" />
          </div>
        ),
      )}
      {session.speaking && (
        <div className="flex gap-2.5">
          <Avatar name={agent} agent className="mt-0.5" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-primary text-xs font-medium">{agent}</span>
              <VoiceBars active />
              <span className="text-muted-foreground text-[11px]">speaking</span>
            </div>
            <p className="text-muted-foreground text-[13px] leading-relaxed">{session.speaking}</p>
          </div>
        </div>
      )}
      {!lines.length && !session.speaking && (
        <p className="text-muted-foreground py-4 text-center text-xs">Nobody has spoken yet.</p>
      )}
    </div>
  );
};
