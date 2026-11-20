import { useQuery } from '@rocicorp/zero/react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { Bot } from 'lucide-react';
import { Blank } from '@/components/blank';
import { Columns, Facts, Page, Stack } from '@/components/layout';
import { Panel } from '@/components/stat';
import { Dot } from '@/components/status';
import { TurnCard } from '@/components/turn';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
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
      <Stack className="xl:sticky xl:top-0">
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

export const Agents = () => {
  const { name } = useParams({ strict: false });
  const navigate = useNavigate();
  const runtime = useRuntime();
  const [agents, result] = useQuery(queries.agents());
  // The speaker is the one people ask about first.
  const agent =
    agents.find((a) => a.name === name) ?? agents.find((a) => a.name === 'speaker') ?? agents[0];
  if (!agent) {
    return (
      <Blank
        icon={Bot}
        title={result.type === 'complete' ? 'No agent turns yet' : 'Loading agents…'}
        className="h-full"
      >
        {result.type === 'complete' &&
          (runtime?.model
            ? 'An agent is listed after its first turn.'
            : 'No model key is configured. Audio is transcribed and recorded; no agent runs.')}
      </Blank>
    );
  }
  return (
    <Page>
      <div className="flex flex-wrap items-center gap-4">
        <Tabs
          value={agent.name}
          onValueChange={(next) => void navigate({ to: '/agents/$name', params: { name: next } })}
        >
          <TabsList>
            {agents.map((a) => (
              <TabsTrigger key={a.name} value={a.name} className="gap-2 capitalize">
                <Dot tone={a.status === 'idle' ? 'muted' : 'info'} pulse={a.status !== 'idle'} />
                {a.name}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <span className="text-muted-foreground min-w-0 truncate text-sm">
          {runtime?.model ? `Model: ${runtime.model}` : ''}
        </span>
      </div>
      <Turns key={agent.name} agent={agent} />
    </Page>
  );
};
