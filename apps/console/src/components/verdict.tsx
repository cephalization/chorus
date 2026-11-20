import { Progress } from '@/components/ui/progress';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { percent } from '@/lib/format';
import { cn } from '@/lib/utils';

/** The probabilities a classifier returns, in display order, with what each one estimates. */
export const FIELDS: ReadonlyArray<readonly [key: string, short: string, long: string]> = [
  ['toAgent', 'To agent', 'The line is addressed to the agent'],
  ['namesAgent', 'Named', 'The line says the agent’s name'],
  ['toSomeoneElse', 'To others', 'The line is addressed to someone else'],
  ['expectsResponse', 'Expects reply', 'The speaker is waiting for an answer'],
  ['answersAgent', 'Answers agent', 'The line answers something the agent asked'],
  ['onAgentTopic', 'On topic', 'The line continues what the agent was talking about'],
  ['complete', 'Complete', 'The sentence is complete'],
  ['needsResearch', 'Research', 'Answering needs work beyond conversation'],
  ['interruption', 'Interruption', 'The speaker means to take the floor'],
  ['backchannel', 'Backchannel', 'A “yeah” or “mm-hmm” that needs no reply'],
];

const known = new Set(FIELDS.map(([key]) => key));

const ordered = (verdict: Readonly<Record<string, number>>) =>
  verdict && typeof verdict === 'object'
    ? [
        ...FIELDS.filter(([key]) => key in verdict),
        ...Object.keys(verdict)
          .filter((key) => !known.has(key))
          .map((key) => [key, key, key] as const),
      ]
    : [];

const heat = (value: number) =>
  value >= 0.7 ? 'bg-live' : value >= 0.3 ? 'bg-warn/70' : 'bg-muted-foreground/20';

/** Every probability as a labelled bar. */
export const VerdictBars = ({ verdict }: { verdict: Readonly<Record<string, number>> }) => (
  <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 text-xs">
    {ordered(verdict).map(([key, short, long]) => (
      <div key={key} className="col-span-3 grid grid-cols-subgrid items-center" title={long}>
        <span className="text-muted-foreground">{short}</span>
        <Progress value={(verdict[key] ?? 0) * 100} className="h-1.5" />
        <span className="w-9 text-right font-mono tabular-nums">{percent(verdict[key] ?? 0)}</span>
      </div>
    ))}
  </div>
);

/** The same probabilities as a row of cells, for scanning many decisions at once. */
export const VerdictCells = ({ verdict }: { verdict: Readonly<Record<string, number>> }) => (
  <div className="flex gap-0.5">
    {ordered(verdict).map(([key, short]) => (
      <Tooltip key={key}>
        <TooltipTrigger asChild>
          <span className={cn('size-3.5 rounded-sm', heat(verdict[key] ?? 0))} />
        </TooltipTrigger>
        <TooltipContent>
          {short} {percent(verdict[key] ?? 0)}
        </TooltipContent>
      </Tooltip>
    ))}
  </div>
);
