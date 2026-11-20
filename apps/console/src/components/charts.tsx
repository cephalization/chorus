import { useId } from 'react';
import { cn } from '@/lib/utils';

/**
 * A small line with a soft fill and a dot on the latest value. It shows shape, not values: the
 * number it belongs to is always printed next to it.
 */
export const Spark = ({
  values,
  className,
  color = 'var(--primary)',
  min,
  max,
  height = 36,
}: {
  values: ReadonlyArray<number>;
  className?: string;
  color?: string;
  /** Fix the scale; by default it fits the data (from zero). */
  min?: number;
  max?: number;
  height?: number;
}) => {
  const id = useId();
  const width = 160;
  if (values.length < 2) {
    return (
      <svg viewBox={`0 0 ${width} ${height}`} className={cn('w-full', className)} aria-hidden>
        <line
          x1="0"
          x2={width}
          y1={height - 1}
          y2={height - 1}
          stroke="var(--border)"
          strokeDasharray="2 4"
        />
      </svg>
    );
  }
  const lo = min ?? 0;
  const hi = Math.max(max ?? Math.max(...values), lo + 1e-9);
  const pad = 3;
  const x = (i: number) => (i / (values.length - 1)) * (width - pad * 2) + pad;
  const y = (v: number) =>
    height - pad - ((Math.min(Math.max(v, lo), hi) - lo) / (hi - lo)) * (height - pad * 2);
  const points = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  const last = values.length - 1;
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className={cn('w-full overflow-visible', className)}
      style={{ height }}
      aria-hidden
    >
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.28" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path
        d={`M${x(0)},${height} L${points.join(' L')} L${x(last)},${height} Z`}
        fill={`url(#${id})`}
      />
      <path
        d={`M${points.join(' L')}`}
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      <circle cx={x(last)} cy={y(values[last]!)} r="2" fill={color} />
    </svg>
  );
};

/** Latency distribution as bars: how many calls fell in each bucket. */
export const Histogram = ({
  values,
  buckets = 24,
  color = 'var(--primary)',
  format,
}: {
  values: ReadonlyArray<number>;
  buckets?: number;
  color?: string;
  format: (value: number) => string;
}) => {
  if (!values.length) {
    return <div className="text-muted-foreground py-6 text-center text-xs">No samples yet</div>;
  }
  const hi = Math.max(...values);
  const lo = Math.min(...values);
  const span = Math.max(hi - lo, 1e-9);
  const counts = Array.from({ length: buckets }, () => 0);
  for (const v of values) counts[Math.min(buckets - 1, Math.floor(((v - lo) / span) * buckets))]!++;
  const peak = Math.max(...counts);
  return (
    <div>
      <div className="flex h-16 items-end gap-px">
        {counts.map((c, i) => (
          <div
            key={i}
            className="flex-1 rounded-t-[2px]"
            title={`${format(lo + (i / buckets) * span)} – ${format(lo + ((i + 1) / buckets) * span)}: ${c}`}
            style={{
              height: `${c ? Math.max(6, (c / peak) * 100) : 2}%`,
              background: c ? color : 'var(--border)',
              opacity: c ? 0.85 : 1,
            }}
          />
        ))}
      </div>
      <div className="text-muted-foreground tnum mt-1 flex justify-between text-[10px]">
        <span>{format(lo)}</span>
        <span>{format(hi)}</span>
      </div>
    </div>
  );
};

/** Equaliser bars that move while the agent is speaking. */
export const VoiceBars = ({ active, className }: { active: boolean; className?: string }) => (
  <span className={cn('inline-flex h-3 items-center gap-[2px]', className)} aria-hidden>
    {[0, 1, 2, 3].map((i) => (
      <span
        key={i}
        className={cn(
          'w-[2px] rounded-full',
          active ? 'bg-live animate-voice h-3' : 'bg-muted-foreground/40 h-1',
        )}
        style={active ? { animationDelay: `${i * 0.13}s` } : undefined}
      />
    ))}
  </span>
);
