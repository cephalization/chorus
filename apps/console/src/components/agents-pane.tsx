import { useQuery } from '@rocicorp/zero/react';
import { Bot } from 'lucide-react';
import { useState } from 'react';
import { Blank } from '@/components/blank';
import { Frame, Stack } from '@/components/layout';
import { Dot } from '@/components/status';
import { Run } from '@/components/run';
import { Button } from '@/components/ui/button';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item';
import { compact } from '@/lib/format';
import { Ago } from '@/lib/time';
import { useRuntime } from '@/zero/hooks';
import { queries } from '@/zero/queries';
import type { Agent } from '@/zero/schema';
import { useWorkspace } from '@/workspace/store';

const STATUS: Record<Agent['status'], string> = {
  idle: 'idle',
  thinking: 'generating',
  tool: 'running a tool',
};

const Turns = ({ agent }: { agent: string }) => {
  const { open } = useWorkspace();
  const [turns, result] = useQuery(queries.turns({ agent, limit: 8 }));
  if (!turns.length) {
    return (
      <Blank
        icon={Bot}
        title={result.type === 'complete' ? 'No turns recorded' : 'Loading turns…'}
      />
    );
  }
  return (
    <Stack className="gap-0">
      {turns.map((turn) => (
        <Run key={turn.id} turn={turn} />
      ))}
      <Button
        variant="ghost"
        size="sm"
        className="m-2"
        onClick={() => open({ kind: 'agent', name: agent })}
      >
        All turns
      </Button>
    </Stack>
  );
};

/** Each agent with what it is doing now, and the latest turns of the one that is picked. */
export const AgentsPane = () => {
  const runtime = useRuntime();
  const [agents, result] = useQuery(queries.agents());
  const [picked, setPicked] = useState<string>();
  const agent =
    agents.find((a) => a.name === picked) ?? agents.find((a) => a.name === 'speaker') ?? agents[0];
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
            : 'No model key is configured, so no agent runs.')}
      </Blank>
    );
  }
  return (
    <Frame>
      <ItemGroup className="shrink-0 gap-1 border-b p-2">
        {agents.map((a) => (
          <Item
            key={a.name}
            size="sm"
            asChild
            className={a.name === agent.name ? 'bg-accent' : undefined}
          >
            <button type="button" onClick={() => setPicked(a.name)} className="text-left">
              <ItemMedia>
                <Dot tone={a.status === 'idle' ? 'muted' : 'info'} pulse={a.status !== 'idle'} />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="capitalize">{a.name}</ItemTitle>
                <ItemDescription className="truncate">
                  {STATUS[a.status]} · last active <Ago t={a.updatedAt} />
                </ItemDescription>
              </ItemContent>
              <ItemActions className="text-muted-foreground text-xs tabular-nums">
                {compact(a.turns)} turns
              </ItemActions>
            </button>
          </Item>
        ))}
      </ItemGroup>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Turns key={agent.name} agent={agent.name} />
      </div>
    </Frame>
  );
};
