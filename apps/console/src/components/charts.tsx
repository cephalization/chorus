import { useMemo } from 'react';
import { Area, AreaChart, Bar, BarChart, XAxis, YAxis } from 'recharts';
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart';
import { clock, ms } from '@/lib/format';
import { cn } from '@/lib/utils';

export type ChartTone = 'live' | 'info' | 'warn' | 'stop';

const config = (label: string, tone: ChartTone): ChartConfig => ({
  value: { label, color: `var(--${tone})` },
});

/** A small trend line with no axes. `points` are oldest first. */
export const Sparkline = ({
  points,
  tone = 'live',
  label = 'Value',
  format = String,
  className,
}: {
  points: ReadonlyArray<{ t: number; value: number }>;
  tone?: ChartTone;
  label?: string;
  format?: (value: number) => string;
  className?: string;
}) => (
  <ChartContainer config={config(label, tone)} className={cn('aspect-auto h-14 w-full', className)}>
    <AreaChart
      data={points as Array<{ t: number; value: number }>}
      margin={{ top: 4, right: 0, bottom: 0, left: 0 }}
    >
      <YAxis hide domain={[0, (max: number) => (max > 0 ? max * 1.15 : 1)]} />
      <XAxis hide dataKey="t" />
      <ChartTooltip
        cursor={false}
        content={
          <ChartTooltipContent
            hideIndicator
            labelFormatter={(_, payload) => clock(Number(payload[0]?.payload?.t ?? 0))}
            formatter={(value) => format(Number(value))}
          />
        }
      />
      <Area
        dataKey="value"
        type="monotone"
        stroke="var(--color-value)"
        fill="var(--color-value)"
        fillOpacity={0.12}
        strokeWidth={1.5}
        isAnimationActive={false}
        dot={false}
      />
    </AreaChart>
  </ChartContainer>
);

/** How a set of durations is distributed, in equal buckets from fastest to slowest. */
export const Histogram = ({
  values,
  tone = 'info',
  buckets = 16,
  className,
}: {
  values: ReadonlyArray<number>;
  tone?: ChartTone;
  buckets?: number;
  className?: string;
}) => {
  const data = useMemo(() => {
    if (!values.length) return [];
    const sorted = [...values].sort((a, b) => a - b);
    const low = sorted[0]!;
    // The slowest few would flatten everything else; they land in the last bucket.
    const high = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.98))]!;
    const width = Math.max(1, (high - low) / buckets);
    const counts = Array.from({ length: buckets }, (_, i) => ({ from: low + i * width, value: 0 }));
    for (const v of sorted) counts[Math.min(buckets - 1, Math.floor((v - low) / width))]!.value++;
    return counts;
  }, [values, buckets]);
  return (
    <ChartContainer
      config={config('Calls', tone)}
      className={cn('aspect-auto h-24 w-full', className)}
    >
      <BarChart data={data} margin={{ top: 4, right: 0, bottom: 0, left: 0 }} barCategoryGap={1}>
        <XAxis
          dataKey="from"
          tickLine={false}
          axisLine={false}
          interval="preserveStartEnd"
          ticks={data.length ? [data[0]!.from, data.at(-1)!.from] : []}
          tickFormatter={(v: number) => ms(v)}
          height={18}
        />
        <ChartTooltip
          cursor={false}
          content={
            <ChartTooltipContent
              hideIndicator
              labelFormatter={(_, p) => `from ${ms(Number(p[0]?.payload?.from ?? 0))}`}
            />
          }
        />
        <Bar dataKey="value" fill="var(--color-value)" radius={2} isAnimationActive={false} />
      </BarChart>
    </ChartContainer>
  );
};
