import { useVirtualizer } from '@tanstack/react-virtual';
import { AudioLines, ChevronRight, Keyboard } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DecisionBadge, ToneBadge } from '@/components/status';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { VerdictBars } from '@/components/verdict';
import { clock, initials, ms } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { Classification, Line } from '@/zero/schema';

export type TranscriptLine = Line & { readonly classifications: ReadonlyArray<Classification> };

const HUES = ['bg-chart-2/20', 'bg-chart-3/20', 'bg-chart-4/20', 'bg-chart-5/20'];
const hue = (id: string) => {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return HUES[h % HUES.length]!;
};

const Row = ({ line, agent }: { line: TranscriptLine; agent: string }) => {
  if (line.kind === 'note') {
    return (
      <div className="text-muted-foreground flex items-center gap-3 px-4 py-2 text-xs">
        <span className="bg-border h-px flex-1" />
        {line.text} · {clock(line.t)}
        <span className="bg-border h-px flex-1" />
      </div>
    );
  }
  const said = line.kind === 'said';
  const turn = line.classifications.find((g) => g.classifier === 'turn') ?? line.classifications[0];
  return (
    <div className="flex gap-3 px-4 py-2">
      <Avatar className="size-7">
        <AvatarFallback
          className={cn('text-xs', said ? 'bg-primary/15 text-primary' : hue(line.speakerId ?? ''))}
        >
          {said ? <AudioLines className="size-3.5" /> : initials(line.speaker ?? '?')}
        </AvatarFallback>
      </Avatar>
      <Collapsible className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cn('text-sm font-medium', said && 'text-primary')}>
            {said ? agent : line.speaker}
          </span>
          <span className="text-muted-foreground font-mono text-xs tabular-nums">
            {clock(line.t)}
          </span>
          {line.typed && <Keyboard className="text-muted-foreground size-3.5" aria-label="Typed" />}
          {line.interrupted && <ToneBadge tone="warn">interrupted</ToneBadge>}
          {line.classifications.map((g) => (
            <DecisionBadge
              key={g.id}
              decision={g.classifier === 'overlap' ? `interruption: ${g.decision}` : g.decision}
            />
          ))}
          {turn && (
            <CollapsibleTrigger className="text-muted-foreground hover:text-foreground group inline-flex items-center text-xs">
              <ChevronRight className="size-3 transition-transform group-data-[state=open]:rotate-90" />
              scores
            </CollapsibleTrigger>
          )}
        </div>
        <p className="text-sm leading-relaxed wrap-anywhere">{line.text}</p>
        {turn && (
          <CollapsibleContent className="bg-muted/50 mt-2 max-w-md rounded-md border p-3">
            <div className="text-muted-foreground mb-2 text-xs">
              {turn.classifier === 'turn' ? 'Reply' : 'Interruption'} classifier: {turn.decision},{' '}
              {ms(turn.ms)}.
            </div>
            <VerdictBars verdict={turn.verdict} />
          </CollapsibleContent>
        )}
      </Collapsible>
    </div>
  );
};

/**
 * A conversation, oldest line first. Only the rows on screen exist in the page, so a
 * two-thousand-line call scrolls like a twenty-line one. The view follows new lines while it
 * is at the bottom, and stays put when you have scrolled up to read.
 */
export const Transcript = ({
  lines,
  agent,
  speaking,
}: {
  lines: ReadonlyArray<TranscriptLine>;
  agent: string;
  speaking?: string | null | undefined;
}) => {
  const scroller = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const virtual = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 64,
    getItemKey: (index) => lines[index]!.id,
    overscan: 12,
  });
  const last = lines.at(-1)?.id;
  useLayoutEffect(() => {
    if (following && lines.length) virtual.scrollToIndex(lines.length - 1, { align: 'end' });
  }, [last, following, lines.length]);
  // Row heights are measured after the first paint; land on the true bottom once they are.
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      if (following && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    });
    return () => cancelAnimationFrame(id);
  }, [last, speaking]);

  return (
    <div
      ref={scroller}
      className="min-h-0 flex-1 overflow-y-auto"
      onScroll={(e) => {
        const el = e.currentTarget;
        setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
      }}
    >
      <div className="relative w-full" style={{ height: virtual.getTotalSize() }}>
        {virtual.getVirtualItems().map((item) => (
          <div
            key={item.key}
            ref={virtual.measureElement}
            data-index={item.index}
            className="absolute top-0 left-0 w-full"
            style={{ transform: `translateY(${item.start}px)` }}
          >
            <Row line={lines[item.index]!} agent={agent} />
          </div>
        ))}
      </div>
      {speaking && (
        <div className="flex gap-3 px-4 py-2">
          <Avatar className="size-7">
            <AvatarFallback className="bg-primary/15 text-primary">
              <AudioLines className="size-3.5 animate-pulse" />
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-primary text-sm font-medium">{agent}</span>
              <ToneBadge tone="live">playing</ToneBadge>
            </div>
            <p className="text-muted-foreground text-sm leading-relaxed wrap-anywhere">
              {speaking}
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
