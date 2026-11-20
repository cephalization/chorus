import type { Gate } from '@teno/ops/state';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Hint } from '@/components/ui/tooltip';
import { percent } from '@/lib/format';
import { cn } from '@/lib/utils';

export const decisionVariant = (decision: string): BadgeVariant =>
  decision === 'reply'
    ? 'live'
    : decision === 'maybe'
      ? 'warn'
      : decision === 'stop'
        ? 'stop'
        : 'muted';

export const DecisionBadge = ({ gate }: { gate: Pick<Gate, 'decision' | 'gate'> }) => (
  <Badge variant={decisionVariant(gate.decision)}>
    {gate.gate === 'overlap' ? `overlap · ${gate.decision}` : gate.decision}
  </Badge>
);

/** What each probability asks, in the order the decision reads them. */
export const QUESTIONS: Record<string, { short: string; long: string }> = {
  toAgent: { short: 'to agent', long: 'The line is addressed to the agent' },
  namesAgent: { short: 'names it', long: 'The line uses the agent’s name' },
  toSomeoneElse: { short: 'to other', long: 'The line is addressed to someone else' },
  expectsResponse: { short: 'expects', long: 'The speaker expects a response' },
  answersAgent: { short: 'answers', long: 'The line answers something the agent asked' },
  onAgentTopic: { short: 'on topic', long: 'The line continues what the agent was talking about' },
  complete: { short: 'complete', long: 'The speaker finished their thought' },
  needsResearch: { short: 'research', long: 'Answering needs work beyond conversation' },
  wantsStop: { short: 'wants stop', long: 'The speaker wants the agent to stop talking' },
};

const order = Object.keys(QUESTIONS);
const sorted = (verdict: Gate['verdict']) =>
  Object.entries(verdict).sort(
    ([a], [b]) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99),
  );

/** One labelled bar per probability, with the 0.3 and 0.7 bands marked. */
export const VerdictBars = ({
  verdict,
  className,
}: {
  verdict: Gate['verdict'];
  className?: string;
}) => (
  <div className={cn('grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1', className)}>
    {sorted(verdict).map(([key, value]) => (
      <Hint key={key} label={QUESTIONS[key]?.long ?? key}>
        <div className="contents">
          <span className="text-muted-foreground text-[11px]">{QUESTIONS[key]?.short ?? key}</span>
          <span className="bg-muted relative h-1.5 overflow-hidden rounded-full">
            <span
              className={cn(
                'absolute inset-y-0 left-0 rounded-full',
                value >= 0.7 ? 'bg-live' : value >= 0.3 ? 'bg-warn' : 'bg-muted-foreground/50',
              )}
              style={{ width: percent(value) }}
            />
            <span className="bg-background/70 absolute inset-y-0 left-[30%] w-px" />
            <span className="bg-background/70 absolute inset-y-0 left-[70%] w-px" />
          </span>
          <span className="tnum text-right font-mono text-[11px]">{value.toFixed(2)}</span>
        </div>
      </Hint>
    ))}
  </div>
);

/** The same probabilities as a row of cells, for tables: darker means more likely. */
export const VerdictCells = ({ verdict, keys }: { verdict: Gate['verdict']; keys: string[] }) => (
  <div className="flex gap-[3px]">
    {keys.map((key) => {
      const value = verdict[key];
      return (
        <Hint
          key={key}
          label={
            value === undefined
              ? `${QUESTIONS[key]?.short ?? key}: not asked`
              : `${QUESTIONS[key]?.long ?? key}: ${value.toFixed(2)}`
          }
        >
          <span
            className="size-4 rounded-[3px] border border-transparent"
            style={
              value === undefined
                ? { borderColor: 'var(--border)' }
                : {
                    background: `color-mix(in oklab, var(--${value >= 0.7 ? 'live' : value >= 0.3 ? 'warn' : 'muted-foreground'}) ${Math.round(18 + value * 82)}%, transparent)`,
                  }
            }
          />
        </Hint>
      );
    })}
  </div>
);
