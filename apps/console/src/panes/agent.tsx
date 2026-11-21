import { useQuery } from '@rocicorp/zero/react';
import { Bot } from 'lucide-react';
import { Blank } from '@/components/blank';
import { Columns, Facts, Page, Stack } from '@/components/layout';
import { Panel } from '@/components/stat';
import { Dot, ToneBadge } from '@/components/status';
import { TurnCard } from '@/components/turn';
import { compact, ms, percentile } from '@/lib/format';
import { useRuntime } from '@/zero/hooks';
import { queries } from '@/zero/queries';
import type { Agent } from '@/zero/schema';

const Turns = ({ agent }: { agent: Agent }) => {
  const [turns, result] = useQuery(queries.turns({ agent: agent.name, limit: 40 }));
  const took = turns.flatMap((t) => (t.endedAt == null ? [] : [t.endedAt - t.startedAt]));
  return (
    <Columns>
      <Stack>
        {turns.length ? (
          turns.map((turn) => <TurnCard key={turn.id} turn={turn} />)
        ) : (
          <Blank
            icon={Bot}
            title={result.type === 'complete' ? 'No turns recorded' : 'Loading turns…'}
          />
        )}
      </Stack>
      <Stack className="@5xl:sticky @5xl:top-0">
        <Panel
          title="Summary"
          description="Each card is one turn: the prompt, the model output and the tool calls. Newest first."
        >
          <Facts
            rows={[
              ['Turns', compact(agent.turns)],
              ['Interrupted', compact(agent.interrupted)],
              ['Failed', compact(agent.failed)],
              ['Median turn', took.length ? ms(percentile(took, 0.5)) : '–'],
              ['p95 turn', took.length ? ms(percentile(took, 0.95)) : '–'],
              ['Tool calls', compact(agent.toolCalls)],
              [
                'Tool calls per turn',
                agent.turns ? (agent.toolCalls / agent.turns).toFixed(1) : '–',
              ],
              ['Tokens in', compact(agent.inputTokens)],
              ['Tokens out', compact(agent.outputTokens)],
            ]}
          />
        </Panel>
      </Stack>
    </Columns>
  );
};

const STATUS: Record<Agent['status'], string> = {
  idle: 'idle',
  thinking: 'generating',
  tool: 'running a tool',
};

/** Every recorded turn of one agent, with its totals. */
export const AgentPane = ({ name }: { name: string }) => {
  const runtime = useRuntime();
  const [agents, result] = useQuery(queries.agents());
  const agent = agents.find((a) => a.name === name);
  if (!agent) {
    return (
      <Blank
        icon={Bot}
        title={result.type === 'complete' ? `No turns by ${name} yet` : 'Loading the agent…'}
        className="h-full"
      >
        {result.type === 'complete' &&
          (runtime?.model
            ? 'An agent is listed after its first turn.'
            : 'No model key is configured. Audio is transcribed and recorded; no agent runs.')}
      </Blank>
    );
  }
  const busy = agent.status !== 'idle';
  return (
    <Page>
      <div className="flex flex-wrap items-center gap-4">
        <h2 className="text-sm font-medium capitalize">{agent.name}</h2>
        <ToneBadge tone={busy ? 'info' : 'muted'} className="gap-1.5">
          <Dot tone={busy ? 'info' : 'muted'} pulse={busy} />
          {STATUS[agent.status]}
        </ToneBadge>
        <span className="text-muted-foreground min-w-0 truncate text-sm">
          {runtime?.model ? `Model: ${runtime.model}` : ''}
        </span>
      </div>
      <Turns key={agent.name} agent={agent} />
    </Page>
  );
};
