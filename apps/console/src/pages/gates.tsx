import { percentile, type OpsState } from '@teno/ops/state';
import { Filter } from 'lucide-react';
import { useState } from 'react';
import { Histogram } from '@/components/charts';
import { Empty, PageHeader, Stat } from '@/components/common';
import { DecisionBadge, QUESTIONS, VerdictBars, VerdictCells } from '@/components/gates';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Hint } from '@/components/ui/tooltip';
import { clock, ms, percent } from '@/lib/format';
import { href } from '@/lib/store';
import { cn } from '@/lib/utils';

const TURN_KEYS = [
  'toAgent',
  'namesAgent',
  'toSomeoneElse',
  'expectsResponse',
  'answersAgent',
  'onAgentTopic',
  'complete',
  'needsResearch',
];

export const Gates = ({ state }: { state: OpsState }) => {
  const [filter, setFilter] = useState('all');
  const [open, setOpen] = useState<number>();
  const c = state.counts;
  const turn = {
    reply: c['turn:reply'] ?? 0,
    maybe: c['turn:maybe'] ?? 0,
    ignore: c['turn:ignore'] ?? 0,
  };
  const total = turn.reply + turn.maybe + turn.ignore;
  const overlap = { stop: c['overlap:stop'] ?? 0, continue: c['overlap:continue'] ?? 0 };
  const rows = [...state.gates]
    .reverse()
    .filter(
      (g) =>
        filter === 'all' || g.decision === filter || (filter === 'overlap' && g.gate === 'overlap'),
    );

  return (
    <>
      <PageHeader
        title="Gates"
        description={`Cheap checks that decide whether a line wakes an agent · ${state.info.gates}`}
      >
        <Tabs value={filter} onValueChange={setFilter}>
          <TabsList>
            {['all', 'reply', 'maybe', 'ignore', 'overlap'].map((f) => (
              <TabsTrigger key={f} value={f} className="capitalize">
                {f}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </PageHeader>
      <div className="space-y-4 p-6">
        <div className="grid gap-4 lg:grid-cols-4">
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle>Turn decisions since boot</CardTitle>
              <span className="text-muted-foreground tnum ml-auto text-[11px]">
                {total} lines judged
              </span>
            </CardHeader>
            <CardContent>
              <div className="bg-muted flex h-3 overflow-hidden rounded-full">
                <span className="bg-live" style={{ flex: turn.reply }} />
                <span className="bg-warn" style={{ flex: turn.maybe }} />
                <span className="bg-muted-foreground/40" style={{ flex: turn.ignore }} />
              </div>
              <div className="mt-3 grid grid-cols-3 gap-3">
                {(
                  [
                    ['reply', 'bg-live', 'Wakes the speaker to answer'],
                    ['maybe', 'bg-warn', 'Wakes it, told the line is probably not for it'],
                    ['ignore', 'bg-muted-foreground/40', 'Wakes nobody'],
                  ] as const
                ).map(([key, color, meaning]) => (
                  <div key={key}>
                    <div className="flex items-center gap-1.5 text-xs font-medium capitalize">
                      <span className={cn('size-2 rounded-full', color)} /> {key}
                    </div>
                    <div className="tnum text-xl font-semibold">
                      {turn[key]}
                      <span className="text-muted-foreground ml-1.5 text-xs font-normal">
                        {total ? percent(turn[key] / total) : '–'}
                      </span>
                    </div>
                    <div className="text-muted-foreground text-[11px] leading-snug">{meaning}</div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Turn gate latency</CardTitle>
              <span className="text-muted-foreground tnum ml-auto text-[11px]">
                p50 {ms(percentile(state.latency.turnGate, 0.5))} · p95{' '}
                {ms(percentile(state.latency.turnGate, 0.95))}
              </span>
            </CardHeader>
            <CardContent>
              <Histogram values={state.latency.turnGate} format={ms} color="var(--info)" />
            </CardContent>
          </Card>
          <Stat
            label="Talked over the agent"
            value={overlap.stop + overlap.continue}
            detail={`${overlap.stop} stopped it · ${overlap.continue} ignored as backchannel`}
          >
            <div className="text-muted-foreground tnum text-[11px]">
              overlap gate p50 {ms(percentile(state.latency.overlapGate, 0.5))}
            </div>
          </Stat>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>
              <Filter /> Recent decisions
            </CardTitle>
            <span className="text-muted-foreground ml-auto text-[11px]">
              Cells are probabilities: green ≥ 0.7, amber ≥ 0.3. Select a row for exact values.
            </span>
          </CardHeader>
          <CardContent className="px-0 pb-1">
            {rows.length ? (
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-muted-foreground border-b text-left text-[11px]">
                    <th className="py-1.5 pr-2 pl-4 font-medium">Time</th>
                    <th className="px-2 font-medium">Line</th>
                    <th className="px-2 font-medium">Decision</th>
                    <th className="px-2 font-medium">
                      <div className="flex gap-[3px]">
                        {TURN_KEYS.map((k) => (
                          <Hint key={k} label={QUESTIONS[k]!.long}>
                            <span className="w-4 cursor-default text-center">
                              {QUESTIONS[k]!.short[0]!.toUpperCase()}
                            </span>
                          </Hint>
                        ))}
                      </div>
                    </th>
                    <th className="py-1.5 pr-4 pl-2 text-right font-medium">Took</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((g, i) => (
                    <FragmentRow
                      key={`${g.t}-${i}`}
                      open={open === g.t}
                      onToggle={() => setOpen(open === g.t ? undefined : g.t)}
                      gate={g}
                    />
                  ))}
                </tbody>
              </table>
            ) : (
              <Empty
                icon={Filter}
                title={filter === 'all' ? 'No decisions yet' : `No “${filter}” decisions yet`}
              >
                Every transcribed line passes a gate before any agent is woken.
              </Empty>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
};

const FragmentRow = ({
  gate: g,
  open,
  onToggle,
}: {
  gate: OpsState['gates'][number];
  open: boolean;
  onToggle: () => void;
}) => (
  <>
    <tr
      onClick={onToggle}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onToggle())}
      tabIndex={0}
      aria-expanded={open}
      className={cn(
        'hover:bg-accent/40 cursor-pointer border-b outline-none last:border-0 focus-visible:bg-accent/60',
        open && 'bg-accent/40',
      )}
    >
      <td className="text-muted-foreground tnum py-2 pr-2 pl-4 align-top font-mono text-[11px] whitespace-nowrap">
        {clock(g.t)}
      </td>
      <td className="w-full max-w-0 px-2 py-2 align-top">
        <span className="font-medium">{g.speaker}</span>{' '}
        <span className="text-muted-foreground">“{g.text}”</span>
      </td>
      <td className="px-2 py-1.5 align-top whitespace-nowrap">
        <DecisionBadge gate={g} />
      </td>
      <td className="px-2 py-2 align-top">
        <VerdictCells verdict={g.verdict} keys={TURN_KEYS} />
      </td>
      <td className="tnum py-2 pr-4 pl-2 text-right align-top font-mono whitespace-nowrap">
        {ms(g.ms)}
      </td>
    </tr>
    {open && (
      <tr className="bg-accent/20 border-b">
        <td />
        <td colSpan={4} className="px-2 py-3 pr-4">
          <VerdictBars verdict={g.verdict} className="max-w-md" />
          <a
            href={href('sessions', g.sessionId)}
            className="text-primary mt-2 inline-block text-[11px] hover:underline"
          >
            Open the conversation
          </a>
        </td>
      </tr>
    )}
  </>
);
