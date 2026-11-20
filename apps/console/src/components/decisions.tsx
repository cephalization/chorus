import { percent } from '@/lib/format';
import { cn } from '@/lib/utils';

const PARTS = [
  ['reply', 'Reply', 'bg-live', 'Starts a speaker turn'],
  [
    'maybe',
    'Maybe',
    'bg-warn',
    'Starts a speaker turn, with a note that the line is probably for someone else',
  ],
  ['ignore', 'Ignore', 'bg-muted-foreground/40', 'No turn started'],
] as const;

/** The split of reply-classifier decisions, as one bar and a legend. */
export const DecisionSplit = ({
  counts,
  detailed,
}: {
  counts: Readonly<Record<string, number>>;
  detailed?: boolean;
}) => {
  const total = PARTS.reduce((n, [key]) => n + (counts[key] ?? 0), 0);
  return (
    <div className="flex flex-col gap-3">
      <div className="bg-muted flex h-2 overflow-hidden rounded-full">
        {PARTS.map(([key, , color]) => (
          <div
            key={key}
            className={color}
            style={{ width: `${total ? ((counts[key] ?? 0) / total) * 100 : 0}%` }}
          />
        ))}
      </div>
      <div className="grid grid-cols-3 gap-4">
        {PARTS.map(([key, label, color, meaning]) => (
          <div key={key} className="flex min-w-0 flex-col gap-1">
            <div className="text-muted-foreground flex items-center gap-1.5 text-xs">
              <span className={cn('size-2 rounded-full', color)} />
              {label}
            </div>
            <div className="flex items-baseline gap-1.5 tabular-nums">
              <span className={detailed ? 'text-xl font-semibold' : 'text-sm font-medium'}>
                {counts[key] ?? 0}
              </span>
              <span className="text-muted-foreground text-xs">
                {total ? percent((counts[key] ?? 0) / total) : '–'}
              </span>
            </div>
            {detailed && <p className="text-muted-foreground text-xs">{meaning}</p>}
          </div>
        ))}
      </div>
    </div>
  );
};
