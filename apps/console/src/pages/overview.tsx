import { percentile, type AgentState, type OpsState, type Session } from '@teno/ops/state';
import { Activity, Bot, Coins, Ear, Filter, Radio, Timer, Users, Volume2 } from 'lucide-react';
import { Spark, VoiceBars } from '@/components/charts';
import { Avatar, Dot, Empty, PageHeader, Stat } from '@/components/common';
import { Timeline } from '@/components/timeline';
import { Transcript } from '@/components/transcript';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { bytes, compact, duration, ms, percent } from '@/lib/format';
import { href } from '@/lib/store';

const LiveRoom = ({ session, agent, now }: { session: Session; agent: string; now: number }) => (
  <Card>
    <CardHeader className="border-b pb-3">
      <Dot tone="live" pulse />
      <a
        href={href('sessions', session.id)}
        className="min-w-0 truncate text-sm font-medium hover:underline"
      >
        {session.roomId || session.id}
      </a>
      <Badge variant="outline">{session.host}</Badge>
      <div className="ml-auto flex items-center gap-3">
        <span className="flex -space-x-1.5">
          {Object.values(session.participants).map((name) => (
            <Avatar key={name} name={name} className="ring-card ring-2" />
          ))}
        </span>
        <span className="text-muted-foreground tnum text-xs">
          {duration(now - session.startedAt)}
        </span>
      </div>
    </CardHeader>
    <CardContent className="pt-3">
      <Transcript session={session} agent={agent} limit={8} compact className="max-h-72" />
    </CardContent>
  </Card>
);

const AgentRow = ({ agent }: { agent: AgentState }) => {
  const turn = agent.turns.at(-1);
  const busy = agent.status !== 'idle';
  const tool = turn?.entries.findLast((e) => e.kind === 'tool');
  return (
    <a
      href={href('agents', agent.name)}
      className="hover:bg-accent/50 -mx-2 flex items-center gap-3 rounded-lg px-2 py-2"
    >
      <span className="bg-muted flex size-8 items-center justify-center rounded-lg">
        <Bot className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium capitalize">{agent.name}</span>
          <Dot tone={busy ? 'info' : 'muted'} pulse={busy} />
          <span className="text-muted-foreground text-[11px]">
            {agent.status === 'tool' && tool?.kind === 'tool'
              ? `running ${tool.name}`
              : agent.status}
          </span>
        </div>
        <div className="text-muted-foreground tnum truncate text-[11px]">
          {agent.wakes} wakes · {agent.toolCalls} tool calls ·{' '}
          {compact(agent.inputTokens + agent.outputTokens)} tokens
        </div>
      </div>
    </a>
  );
};

export const Overview = ({ state, now }: { state: OpsState; now: number }) => {
  const sessions = Object.values(state.sessions);
  const live = sessions
    .filter((s) => s.endedAt === undefined)
    .sort((a, b) => b.lastActivity - a.lastActivity);
  const people = new Set(live.flatMap((s) => Object.keys(s.participants))).size;
  const c = state.counts;
  const judged = (c['turn:reply'] ?? 0) + (c['turn:maybe'] ?? 0) + (c['turn:ignore'] ?? 0);
  const sample = state.samples.at(-1);
  const agents = Object.values(state.agents);
  const speaking = live.some((s) => s.speaking);

  return (
    <>
      <PageHeader
        title="Overview"
        description={`${state.info.agent} · up ${duration(now - state.startedAt)} · release ${state.info.release}`}
      >
        {speaking && (
          <Badge variant="live">
            <VoiceBars active /> speaking
          </Badge>
        )}
        <Badge variant={live.length ? 'live' : 'muted'}>
          <Radio /> {live.length} live
        </Badge>
      </PageHeader>

      <div className="space-y-4 p-6">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 2xl:grid-cols-6">
          <Stat
            icon={Users}
            label="Live sessions"
            value={live.length}
            detail={`${people} ${people === 1 ? 'person' : 'people'} in rooms · ${c.sessions ?? 0} since boot`}
          />
          <Stat
            icon={Ear}
            label="Lines heard"
            value={compact(c.utterances ?? 0)}
            detail={`${c.noise ?? 0} clips dropped as noise`}
          />
          <Stat
            icon={Volume2}
            label="Replies spoken"
            value={compact(c.said ?? 0)}
            detail={
              judged
                ? `answered ${percent((c['turn:reply'] ?? 0) / judged)} of lines · ${c.interrupted ?? 0} cut off`
                : 'no lines judged yet'
            }
          />
          <Stat
            icon={Timer}
            label="Time to first word"
            value={ms(percentile(state.latency.response, 0.5)).replace(/ (ms|s)$/, '')}
            unit={(ms(percentile(state.latency.response, 0.5)).match(/(ms|s)$/) ?? [''])[0]}
            detail={`p95 ${ms(percentile(state.latency.response, 0.95))} · median of ${state.latency.response.length}`}
          >
            <Spark values={state.latency.response} />
          </Stat>
          <Stat
            icon={Filter}
            label="Turn gate"
            value={ms(percentile(state.latency.turnGate, 0.5)).replace(/ (ms|s)$/, '')}
            unit={(ms(percentile(state.latency.turnGate, 0.5)).match(/(ms|s)$/) ?? [''])[0]}
            detail={`p95 ${ms(percentile(state.latency.turnGate, 0.95))} · ${state.info.gates}`}
          >
            <Spark values={state.latency.turnGate} color="var(--info)" />
          </Stat>
          <Stat
            icon={Coins}
            label="Tokens"
            value={compact((c['tokens:in'] ?? 0) + (c['tokens:out'] ?? 0))}
            detail={`${compact(c['tokens:in'] ?? 0)} in · ${compact(c['tokens:out'] ?? 0)} out`}
          />
        </div>

        <div className="grid gap-4 xl:grid-cols-3">
          <div className="space-y-4 xl:col-span-2">
            {live.length ? (
              live.map((s) => (
                <LiveRoom key={s.id} session={s} agent={state.info.agent} now={now} />
              ))
            ) : (
              <Card>
                <Empty icon={Radio} title="No live sessions">
                  {state.info.agent} is not in a room. Join a voice channel and run{' '}
                  <code className="font-mono">/join</code>, and the conversation appears here as it
                  happens.
                </Empty>
              </Card>
            )}
            <Card>
              <CardHeader>
                <CardTitle>
                  <Activity /> Activity
                </CardTitle>
              </CardHeader>
              <CardContent className="max-h-[28rem] overflow-y-auto">
                <Timeline events={state.timeline} agent={state.info.agent} />
              </CardContent>
            </Card>
          </div>

          <div className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle>
                  <Bot /> Agents
                </CardTitle>
              </CardHeader>
              <CardContent>
                {agents.length ? (
                  agents.map((a) => <AgentRow key={a.name} agent={a} />)
                ) : (
                  <p className="text-muted-foreground py-3 text-xs">
                    {state.info.model
                      ? 'No agent has been woken yet. They wake when a gate lets a line through.'
                      : 'Agents are off: no model key is configured, so the stack only listens and records.'}
                  </p>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Process</CardTitle>
                <a
                  href={href('system')}
                  className="text-muted-foreground hover:text-foreground ml-auto text-[11px]"
                >
                  Details
                </a>
              </CardHeader>
              <CardContent className="space-y-3">
                <div>
                  <div className="mb-1 flex items-baseline justify-between text-xs">
                    <span className="text-muted-foreground">CPU</span>
                    <span className="tnum font-mono">{sample ? percent(sample.cpu) : '–'}</span>
                  </div>
                  <Spark
                    values={state.samples.map((s) => s.cpu)}
                    max={Math.max(0.25, ...state.samples.map((s) => s.cpu))}
                    height={28}
                  />
                </div>
                <div>
                  <div className="mb-1 flex items-baseline justify-between text-xs">
                    <span className="text-muted-foreground">Memory</span>
                    <span className="tnum font-mono">{sample ? bytes(sample.rss) : '–'}</span>
                  </div>
                  <Spark values={state.samples.map((s) => s.rss)} color="var(--info)" height={28} />
                </div>
                <div>
                  <div className="mb-1 flex items-baseline justify-between text-xs">
                    <span className="text-muted-foreground">Event loop delay (p99)</span>
                    <span className="tnum font-mono">{sample ? ms(sample.lag) : '–'}</span>
                  </div>
                  <Spark values={state.samples.map((s) => s.lag)} color="var(--warn)" height={28} />
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    </>
  );
};
