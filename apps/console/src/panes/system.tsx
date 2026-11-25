import { useQuery } from '@rocicorp/zero/react';
import type { Metric } from '@chorus/ops/rows';
import { Histogram, Sparkline, type ChartTone } from '@/components/charts';
import { Facts, Page, StatGrid } from '@/components/layout';
import { Panel, Stat } from '@/components/stat';
import { bytes, compact, ms, percent } from '@/lib/format';
import { Elapsed } from '@/lib/time';
import { useCounters, useMeasures, useRuntime } from '@/zero/hooks';
import { queries } from '@/zero/queries';

const Latency = ({ metric, label, tone }: { metric: Metric; label: string; tone: ChartTone }) => {
  const m = useMeasures(metric, 400);
  return (
    <Stat
      label={label}
      value={m.p50 === null ? '–' : ms(m.p50)}
      hint={`p95 ${ms(m.p95)} · last ${m.count} calls`}
    >
      <Histogram values={m.values} tone={tone} />
    </Stat>
  );
};

const words = (key: string) =>
  key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/:/g, ' · ')
    .toLowerCase();

export const System = () => {
  const runtime = useRuntime();
  const counters = useCounters();
  const [rows] = useQuery(queries.samples({ limit: 300 }));
  const samples = [...rows].reverse();
  const last = samples.at(-1);
  const series = (key: 'cpu' | 'rss' | 'heap' | 'lag') =>
    samples.map((s) => ({ t: s.t, value: s[key] }));

  return (
    <Page>
      <StatGrid>
        <Stat
          label="CPU"
          value={last ? percent(last.cpu) : '–'}
          hint="Of one core, last ten minutes"
        >
          <Sparkline points={series('cpu')} tone="live" label="CPU" format={percent} />
        </Stat>
        <Stat label="Resident memory" value={last ? bytes(last.rss) : '–'} hint="Last ten minutes">
          <Sparkline points={series('rss')} tone="info" label="Memory" format={bytes} />
        </Stat>
        <Stat label="JS heap" value={last ? bytes(last.heap) : '–'} hint="Last ten minutes">
          <Sparkline points={series('heap')} tone="info" label="Heap" format={bytes} />
        </Stat>
        <Stat label="Event loop delay" value={last ? ms(last.lag) : '–'} hint="p99 per sample">
          <Sparkline points={series('lag')} tone="warn" label="Delay" format={ms} />
        </Stat>
      </StatGrid>

      <StatGrid>
        <Latency metric="stt" label="Speech to text" tone="live" />
        <Latency metric="tts" label="Text to speech, per sentence" tone="live" />
        <Latency metric="response" label="Time to first word" tone="info" />
        <Latency metric="agentTurn" label="Agent turn" tone="info" />
      </StatGrid>

      <div className="grid items-start gap-4 @4xl:grid-cols-3">
        <Panel title="Deployment">
          {runtime ? (
            <Facts
              rows={[
                ['Agent', runtime.agent],
                ['Release', runtime.release],
                ['Uptime', <Elapsed since={runtime.startedAt} />],
                ['Model', runtime.model ?? 'none'],
                ['Classifier model', runtime.classifier],
                ['Speech to text', runtime.sttUrl],
                ['Text to speech', runtime.ttsUrl],
                ['Workspace', runtime.home],
                ['Node', runtime.node],
                ['Process id', runtime.pid],
              ]}
            />
          ) : (
            <p className="text-muted-foreground text-sm">No runtime row in the database yet.</p>
          )}
        </Panel>
        <Panel title="Runtime counters" description="Since the database was created">
          <Facts rows={counters.entries.map(([key, value]) => [words(key), compact(value)])} />
        </Panel>
        <Panel title="Host counters" description="Since the runtime started">
          <Facts
            rows={Object.entries(runtime?.counters ?? {}).map(([key, value]) => [
              words(key),
              /bytes/i.test(key) ? bytes(value) : compact(value),
            ])}
          />
        </Panel>
      </div>
    </Page>
  );
};
