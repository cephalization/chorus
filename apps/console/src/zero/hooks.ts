import { useQuery } from '@rocicorp/zero/react';
import { useMemo } from 'react';
import type { Metric } from '@chorus/ops/rows';
import { percentile } from '@/lib/format';
import { queries } from './queries.ts';

export const useRuntime = () => useQuery(queries.runtime())[0];

/** Running totals by key; a missing key reads as zero. */
export const useCounters = () => {
  const [rows, result] = useQuery(queries.counters());
  return useMemo(() => {
    const map = new Map(rows.map((row) => [row.key, row.value]));
    return {
      get: (key: string) => map.get(key) ?? 0,
      entries: [...map.entries()].sort(([a], [b]) => a.localeCompare(b)),
      loading: result.type === 'unknown' && rows.length === 0,
    };
  }, [rows, result.type]);
};

/** The latest measurements of one latency, oldest first, with their median and p95. */
export const useMeasures = (metric: Metric, limit = 240) => {
  const [rows] = useQuery(queries.measures({ metric, limit }));
  return useMemo(() => {
    const points = rows.map((row) => ({ t: row.t, value: row.ms })).reverse();
    const values = points.map((p) => p.value);
    return {
      points,
      values,
      count: values.length,
      p50: percentile(values, 0.5),
      p95: percentile(values, 0.95),
    };
  }, [rows]);
};
