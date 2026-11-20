import { Markdown } from '@pierre/words/react';
import type { AgentState, Entry, OpsState, Turn } from '@teno/ops/state';
import { Bot, ChevronRight, MessageSquare, Send, Terminal } from 'lucide-react';
import { useState } from 'react';
import { Dot, Empty, PageHeader, Stat } from '@/components/common';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { clock, compact, ms } from '@/lib/format';
import { href } from '@/lib/store';
import { cn } from '@/lib/utils';

const Tool = ({ entry }: { entry: Extract<Entry, { kind: 'tool' }> }) => {
  const params = (entry.params ?? {}) as {
    command?: string;
    text?: string;
    summary?: string;
    sessionId?: string;
  };
  const Icon = entry.name === 'bash' ? Terminal : entry.name === 'respond' ? MessageSquare : Send;
  const pending = entry.result === undefined;
  return (
    <div className="bg-muted/40 overflow-hidden rounded-lg border">
      <div className="flex items-center gap-2 border-b px-3 py-1.5 text-[11px]">
        <Icon className="text-muted-foreground size-3.5" />
        <span className="font-mono font-medium">{entry.name}</span>
        {params.sessionId && (
          <span className="text-muted-foreground truncate font-mono">→ {params.sessionId}</span>
        )}
        <span className="text-muted-foreground tnum ml-auto">
          {pending ? (
            <span className="inline-flex items-center gap-1.5">
              <Dot tone="info" pulse /> running
            </span>
          ) : (
            ms(entry.ms)
          )}
        </span>
        {entry.failed && <Badge variant="stop">failed</Badge>}
      </div>
      {entry.name === 'bash' ? (
        <pre className="overflow-x-auto px-3 py-2 font-mono text-[12px] leading-relaxed">
          <span className="text-muted-foreground select-none">$ </span>
          {params.command}
        </pre>
      ) : (
        <p className="px-3 py-2 text-[13px] leading-relaxed">
          {params.text ?? params.summary ?? JSON.stringify(entry.params)}
        </p>
      )}
      {entry.result !== undefined && entry.result !== '' && (
        <pre className="text-muted-foreground max-h-48 overflow-auto border-t px-3 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap">
          {entry.result}
        </pre>
      )}
    </div>
  );
};

const TurnCard = ({ turn, active }: { turn: Turn; active: boolean }) => {
  const [open, setOpen] = useState(false);
  const [first, ...rest] = turn.message.split('\n');
  return (
    <Card className="animate-rise gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        <span className="tnum text-muted-foreground font-mono">{clock(turn.startedAt)}</span>
        {active ? (
          <Badge variant="info">
            <Dot tone="info" pulse /> thinking
          </Badge>
        ) : (
          <Badge
            variant={
              turn.outcome === 'done' ? 'muted' : turn.outcome === 'failed' ? 'stop' : 'warn'
            }
          >
            {turn.outcome ?? 'unknown'}
          </Badge>
        )}
        <span className="text-muted-foreground tnum ml-auto">
          {turn.endedAt !== undefined && `${ms(turn.endedAt - turn.startedAt)} · `}
          {compact(turn.inputTokens)} in · {compact(turn.outputTokens)} out
        </span>
      </div>

      <div className="border-info/40 border-l-2 pl-3">
        <div className="text-muted-foreground mb-0.5 text-[11px] font-medium">Woken with</div>
        <p className="text-[13px] leading-relaxed">{first}</p>
        {rest.length > 0 && (
          <>
            <button
              type="button"
              onClick={() => setOpen(!open)}
              aria-expanded={open}
              className="text-muted-foreground hover:text-foreground mt-0.5 inline-flex items-center text-[11px] outline-none focus-visible:underline"
            >
              <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />
              {rest.length} more {rest.length === 1 ? 'line' : 'lines'}
            </button>
            {open && (
              <pre className="bg-muted/50 mt-1 max-h-64 overflow-auto rounded-md p-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap">
                {rest.join('\n')}
              </pre>
            )}
          </>
        )}
      </div>

      {turn.entries.map((entry, i) =>
        entry.kind === 'tool' ? (
          <Tool key={i} entry={entry} />
        ) : entry.kind === 'reasoning' ? (
          <p key={i} className="text-muted-foreground text-[13px] leading-relaxed italic">
            {entry.text}
          </p>
        ) : (
          <div key={i} className="prose-agent">
            <Markdown
              isAnimating={active && i === turn.entries.length - 1}
              caret="block"
              controls={false}
              lineNumbers={false}
            >
              {entry.text}
            </Markdown>
          </div>
        ),
      )}
      {turn.error && <p className="text-stop font-mono text-xs">{turn.error}</p>}
      {!turn.entries.length && !active && !turn.error && (
        <p className="text-muted-foreground text-xs">
          Ended the turn without saying or doing anything.
        </p>
      )}
    </Card>
  );
};

const AgentView = ({ agent }: { agent: AgentState }) => {
  const turns = [...agent.turns].reverse();
  const durations = agent.turns.flatMap((t) =>
    t.endedAt === undefined ? [] : [t.endedAt - t.startedAt],
  );
  const median = durations.length
    ? [...durations].sort((a, b) => a - b)[Math.floor(durations.length / 2)]!
    : null;
  return (
    <div className="space-y-4 p-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat
          label="Wakes"
          value={agent.wakes}
          detail={`${agent.interrupted} cut off · ${agent.failed} failed`}
        />
        <Stat
          label="Median turn"
          value={ms(median)}
          detail={`${durations.length} finished turns kept`}
        />
        <Stat
          label="Tool calls"
          value={agent.toolCalls}
          detail={agent.wakes ? `${(agent.toolCalls / agent.wakes).toFixed(1)} per wake` : ''}
        />
        <Stat
          label="Tokens"
          value={compact(agent.inputTokens + agent.outputTokens)}
          detail={`${compact(agent.inputTokens)} in · ${compact(agent.outputTokens)} out`}
        />
      </div>
      <div className="mx-auto max-w-3xl space-y-3">
        <div className="text-muted-foreground text-xs">
          The monologue, newest turn first. Each turn is one wake: what the agent was told, what it
          thought, and what it did.
        </div>
        {turns.map((turn, i) => (
          <TurnCard
            key={turn.id}
            turn={turn}
            active={i === 0 && agent.status !== 'idle' && turn.outcome === undefined}
          />
        ))}
      </div>
    </div>
  );
};

export const Agents = ({ state, selected }: { state: OpsState; selected?: string }) => {
  const agents = Object.values(state.agents);
  const current = state.agents[selected ?? ''] ?? agents[0];
  return (
    <>
      <PageHeader
        title="Agents"
        description={state.info.model ? `Thinking with ${state.info.model}` : 'No model configured'}
      >
        {agents.length > 0 && current && (
          <Tabs
            value={current.name}
            onValueChange={(name) => (location.hash = href('agents', name))}
          >
            <TabsList>
              {agents.map((a) => (
                <TabsTrigger key={a.name} value={a.name} className="capitalize">
                  <Dot tone={a.status === 'idle' ? 'muted' : 'info'} pulse={a.status !== 'idle'} />
                  {a.name}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        )}
      </PageHeader>
      {current ? (
        <AgentView key={current.name} agent={current} />
      ) : (
        <Empty icon={Bot} title="No agent has run yet" className="flex-1">
          {state.info.model
            ? 'Agents wake when a gate decides a line was meant for them. Their monologue shows up here, live, from the first wake.'
            : 'Set LLM_API_KEY to turn the agents on. Without it the stack only listens and records.'}
        </Empty>
      )}
    </>
  );
};
