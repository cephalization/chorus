import { percentile, type OpsState } from '@teno/ops/state';
import { Histogram, Spark } from '@/components/charts';
import { KeyValue, PageHeader } from '@/components/common';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { bytes, compact, duration, ms, percent } from '@/lib/format';

const Chart = ({
  title,
  value,
  values,
  color,
  max,
}: {
  title: string;
  value: string;
  values: number[];
  color?: string;
  max?: number;
}) => (
  <Card>
    <CardHeader>
      <CardTitle>{title}</CardTitle>
      <span className="tnum ml-auto font-mono text-sm">{value}</span>
    </CardHeader>
    <CardContent>
      <Spark values={values} color={color} max={max} height={64} />
      <div className="text-muted-foreground mt-1 flex justify-between text-[10px]">
        <span>{duration(values.length * 2000)} ago</span>
        <span>now</span>
      </div>
    </CardContent>
  </Card>
);

const Latency = ({ title, values, color }: { title: string; values: number[]; color?: string }) => (
  <Card>
    <CardHeader>
      <CardTitle>{title}</CardTitle>
      <span className="text-muted-foreground tnum ml-auto text-[11px]">
        p50 {ms(percentile(values, 0.5))} · p95 {ms(percentile(values, 0.95))} · last{' '}
        {values.length}
      </span>
    </CardHeader>
    <CardContent>
      <Histogram values={values} format={ms} color={color} />
    </CardContent>
  </Card>
);

const label = (key: string) => key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();

export const System = ({ state, now }: { state: OpsState; now: number }) => {
  const s = state.samples.at(-1);
  const cpu = state.samples.map((x) => x.cpu);
  const counts = Object.entries(state.counts).sort(([a], [b]) => a.localeCompare(b));
  return (
    <>
      <PageHeader
        title="System"
        description="The teno process, the services it talks to, and its counters"
      />
      <div className="space-y-4 p-6">
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <Chart
            title="CPU (of one core)"
            value={s ? percent(s.cpu) : '–'}
            values={cpu}
            max={Math.max(0.25, ...cpu)}
          />
          <Chart
            title="Resident memory"
            value={s ? bytes(s.rss) : '–'}
            values={state.samples.map((x) => x.rss)}
            color="var(--info)"
          />
          <Chart
            title="JS heap"
            value={s ? bytes(s.heap) : '–'}
            values={state.samples.map((x) => x.heap)}
            color="var(--info)"
          />
          <Chart
            title="Event loop delay (p99)"
            value={s ? ms(s.lag) : '–'}
            values={state.samples.map((x) => x.lag)}
            color="var(--warn)"
          />
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <Latency title="Speech to text" values={state.latency.stt} />
          <Latency title="Text to speech (per sentence)" values={state.latency.tts} />
          <Latency title="Time to first word" values={state.latency.response} color="var(--info)" />
          <Latency title="Agent turn" values={state.latency.agentTurn} color="var(--info)" />
        </div>
        <div className="grid gap-4 xl:grid-cols-3">
          <Card>
            <CardHeader>
              <CardTitle>Deployment</CardTitle>
            </CardHeader>
            <CardContent>
              <KeyValue
                rows={[
                  ['Agent', state.info.agent],
                  ['Release', state.info.release],
                  ['Uptime', duration(now - state.startedAt)],
                  ['Model', state.info.model ?? 'not configured'],
                  ['Gates', state.info.gates],
                  ['Speech to text', state.info.sttUrl],
                  ['Text to speech', state.info.ttsUrl],
                  ['Workspace', state.info.home],
                  ['Node', state.info.node],
                  ['Process id', state.info.pid],
                ]}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Runtime counters</CardTitle>
            </CardHeader>
            <CardContent>
              {counts.length ? (
                <KeyValue
                  rows={counts.map(([k, v]) => [k.replace(':', ' · '), compact(v)] as const)}
                />
              ) : (
                <p className="text-muted-foreground text-xs">Nothing counted yet.</p>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Host counters</CardTitle>
            </CardHeader>
            <CardContent>
              {Object.keys(state.hostCounters).length ? (
                <KeyValue
                  rows={Object.entries(state.hostCounters).map(
                    ([k, v]) => [label(k), /bytes/i.test(k) ? bytes(v) : compact(v)] as const,
                  )}
                />
              ) : (
                <p className="text-muted-foreground text-xs">The host reports no counters.</p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
};
