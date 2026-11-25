import { useQuery } from '@rocicorp/zero/react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Bot, Search } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { Blank } from '@/components/blank';
import { Frame, PaneHeader } from '@/components/layout';
import { Run, runMatches } from '@/components/run';
import { Dot, ToneBadge } from '@/components/status';
import { TurnCard } from '@/components/turn';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { compact, ms, percentile } from '@/lib/format';
import { useRuntime } from '@/zero/hooks';
import { queries } from '@/zero/queries';
import type { Agent } from '@/zero/schema';

const STATUS: Record<Agent['status'], string> = {
  idle: 'idle',
  thinking: 'generating',
  tool: 'running a tool',
};

/**
 * One agent's turns, newest first. Each reads as steps in the agent's own words, with the
 * commands under each step; the switch shows the raw log of the same turns instead. Only the
 * turns on screen are drawn, so a long history opens at once.
 */
const Turns = ({ agent, raw, query }: { agent: Agent; raw: boolean; query: string }) => {
  const [all, result] = useQuery(queries.turns({ agent: agent.name, limit: 200 }));
  const turns = useMemo(() => all.filter((turn) => runMatches(turn, query)), [all, query]);
  const scroller = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({
    count: turns.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 160,
    getItemKey: (index) => turns[index]!.id,
    overscan: 4,
  });
  if (!turns.length) {
    return (
      <Blank
        icon={Bot}
        className="flex-1"
        title={
          result.type !== 'complete'
            ? 'Loading turns…'
            : all.length
              ? 'No turn mentions that'
              : 'No turns recorded'
        }
      />
    );
  }
  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
      <div className="relative w-full" style={{ height: virtual.getTotalSize() }}>
        {virtual.getVirtualItems().map((item) => (
          <div
            key={item.key}
            ref={virtual.measureElement}
            data-index={item.index}
            className="absolute top-0 left-0 w-full"
            style={{ transform: `translateY(${item.start}px)` }}
          >
            {raw ? (
              <div className="border-b p-4">
                <TurnCard turn={turns[item.index]!} />
              </div>
            ) : (
              <Run turn={turns[item.index]!} />
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

/** Every recorded turn of one agent, with its totals. */
export const AgentPane = ({ name }: { name: string }) => {
  const runtime = useRuntime();
  const [agents, result] = useQuery(queries.agents());
  const [recent] = useQuery(queries.turns({ agent: name, limit: 200 }));
  const [raw, setRaw] = useState(false);
  const [query, setQuery] = useState('');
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
  const took = recent.flatMap((t) => (t.endedAt == null ? [] : [t.endedAt - t.startedAt]));
  const facts: Array<[string, string]> = [
    ['turns', compact(agent.turns)],
    ['median', took.length ? ms(percentile(took, 0.5)) : '–'],
    ['p95', took.length ? ms(percentile(took, 0.95)) : '–'],
    ['tool calls', compact(agent.toolCalls)],
    ['tokens in', compact(agent.inputTokens)],
    ['tokens out', compact(agent.outputTokens)],
    ['failed', compact(agent.failed)],
    ['interrupted', compact(agent.interrupted)],
  ];
  return (
    <Frame className="@container">
      <PaneHeader
        title={<span className="capitalize">{agent.name}</span>}
        description={
          <span className="tabular-nums">
            {facts.map(([label, value]) => `${value} ${label}`).join(' · ')}
          </span>
        }
      >
        <ToneBadge tone={busy ? 'info' : 'muted'} className="gap-1.5">
          <Dot tone={busy ? 'info' : 'muted'} pulse={busy} />
          {STATUS[agent.status]}
        </ToneBadge>
        <InputGroup className="hidden h-8 w-48 @2xl:flex">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search turns"
            aria-label="Search this agent's turns"
          />
        </InputGroup>
        <Label className="text-muted-foreground flex items-center gap-2 text-xs font-normal">
          <Switch size="sm" checked={raw} onCheckedChange={setRaw} />
          Raw
        </Label>
      </PaneHeader>
      <Turns key={agent.name} agent={agent} raw={raw} query={query} />
    </Frame>
  );
};
