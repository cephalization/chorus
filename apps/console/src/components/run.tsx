/**
 * One turn of an agent, read as work done: the steps in the agent's own words, each with the
 * commands it ran underneath. The steps are what the agent said it was doing (its progress
 * reports, what it said aloud, its handoff, a stretch of its own text); a command belongs to
 * the step that was current when it ran.
 */
import {
  ChevronRight,
  CircleCheck,
  CircleDot,
  Flag,
  Globe,
  MessageSquare,
  Play,
  Search,
  Terminal,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import {
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtStep,
} from '@/components/ai-elements/chain-of-thought';
import { Task, TaskContent, TaskItem, TaskTrigger } from '@/components/ai-elements/task';
import { AgentMarkdown } from '@/components/markdown';
import { ToneBadge, outcomeTone } from '@/components/status';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Spinner } from '@/components/ui/spinner';
import { clock, compact, ms } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { Entry, Turn } from '@/zero/schema';

export type TurnWithEntries = Turn & { readonly entries: ReadonlyArray<Entry> };

export type Step = {
  readonly key: string;
  readonly kind: 'start' | 'progress' | 'said' | 'handoff' | 'text';
  /** What the agent said it was doing, in a line. */
  readonly title: string;
  /** The rest of its text, when there was more than a line. */
  readonly body: string;
  readonly t: number;
  /** Until the next step began, or the turn ended. */
  readonly ms: number | null;
  readonly calls: ReadonlyArray<Entry>;
  readonly reasoning: ReadonlyArray<string>;
};

/** The tool calls that are the agent saying something, not doing something. */
const SPOKEN: Record<string, { kind: Step['kind']; field: string }> = {
  progress: { kind: 'progress', field: 'text' },
  respond: { kind: 'said', field: 'text' },
  handoff: { kind: 'handoff', field: 'summary' },
};

const firstLine = (text: string) => {
  const line = text.trim().split('\n')[0] ?? '';
  return line.length > 180 ? `${line.slice(0, 177)}…` : line;
};

/** A turn's entries as steps, oldest first. */
export const stepsOf = (turn: TurnWithEntries): Step[] => {
  type Draft = {
    -readonly [K in keyof Step]: Step[K] extends ReadonlyArray<infer T> ? T[] : Step[K];
  };
  const steps: Draft[] = [];
  const begin = (kind: Step['kind'], key: string, text: string, t: number): Draft => {
    const title = firstLine(text);
    const step: Draft = {
      key,
      kind,
      title,
      body: text
        .trim()
        .slice(title.endsWith('…') ? 0 : title.length)
        .trim(),
      t,
      ms: null,
      calls: [],
      reasoning: [],
    };
    steps.push(step);
    return step;
  };
  /** The step commands go under: the latest, or one made for what comes before any words. */
  const current = (t: number) =>
    steps.at(-1) ?? begin('start', `${turn.id}:start`, 'Getting started', t);
  for (const entry of turn.entries) {
    if (entry.kind === 'reasoning') {
      if (entry.text?.trim()) current(entry.t).reasoning.push(entry.text.trim());
    } else if (entry.kind === 'text') {
      if (entry.text?.trim()) begin('text', entry.id, entry.text, entry.t);
    } else {
      const spoken = SPOKEN[entry.name ?? ''];
      const words = spoken
        ? (entry.params as Record<string, unknown> | null)?.[spoken.field]
        : undefined;
      if (spoken && typeof words === 'string' && words.trim()) {
        begin(spoken.kind, entry.id, words, entry.t);
      } else current(entry.t).calls.push(entry);
    }
  }
  steps.forEach((step, i) => {
    const until = steps[i + 1]?.t ?? turn.endedAt;
    step.ms = until == null ? null : Math.max(0, until - step.t);
  });
  return steps;
};

const KIND: Record<Step['kind'], LucideIcon> = {
  start: Play,
  progress: CircleDot,
  said: MessageSquare,
  handoff: Flag,
  text: CircleCheck,
};

const TOOL: Record<string, LucideIcon> = {
  bash: Terminal,
  web_search: Search,
  web_fetch: Globe,
};

/** The one argument worth showing on a command's row. */
const headline = (entry: Entry) => {
  const p = (entry.params ?? {}) as Record<string, unknown>;
  const value = p.command ?? p.url ?? p.query ?? p.path ?? p.paths ?? p.name ?? p.text;
  return typeof value === 'string' ? value : JSON.stringify(entry.params ?? {});
};

const SHOWN_LINES = 30;

/** Output of a command: the first lines, and the rest on request with a count of them. */
const Output = ({ label, text }: { label: string; text: string }) => {
  const lines = useMemo(() => text.split('\n'), [text]);
  const [all, setAll] = useState(false);
  const more = lines.length - SHOWN_LINES;
  return (
    <div className="min-w-0">
      <div className="text-muted-foreground mb-1 text-xs">{label}</div>
      <pre className="bg-muted/60 max-h-96 overflow-auto border p-2 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
        {all || more <= 0 ? text : lines.slice(0, SHOWN_LINES).join('\n')}
      </pre>
      {more > 0 && (
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground mt-1 text-xs"
          onClick={() => setAll((on) => !on)}
        >
          {all ? 'Show less' : `Show ${more} more ${more === 1 ? 'line' : 'lines'}`}
        </button>
      )}
    </div>
  );
};

const Command = ({ entry }: { entry: Entry }) => {
  const Icon = TOOL[entry.name ?? ''] ?? Wrench;
  const pending = entry.result === null;
  return (
    <TaskItem>
      <Collapsible>
        <CollapsibleTrigger className="hover:text-foreground group flex w-full items-center gap-2 py-0.5 text-left">
          <ChevronRight className="size-3 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
          <Icon className="size-3.5 shrink-0" />
          <span className="text-foreground shrink-0 text-xs font-medium">{entry.name}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-xs">{headline(entry)}</span>
          {entry.failed && <ToneBadge tone="stop">failed</ToneBadge>}
          {pending ? (
            <Spinner className="size-3" />
          ) : (
            <span className="shrink-0 font-mono text-xs tabular-nums">{ms(entry.ms)}</span>
          )}
        </CollapsibleTrigger>
        <CollapsibleContent className="flex flex-col gap-2 py-2 pl-5">
          <Output label="Called with" text={JSON.stringify(entry.params, null, 2)} />
          {entry.result !== null && <Output label="Returned" text={entry.result ?? ''} />}
        </CollapsibleContent>
      </Collapsible>
    </TaskItem>
  );
};

const StepRow = ({ step, active }: { step: Step; active: boolean }) => {
  const failed = step.calls.filter((c) => c.failed).length;
  return (
    <ChainOfThoughtStep
      icon={KIND[step.kind]}
      status={active ? 'active' : 'complete'}
      className="animate-none"
      label={
        <div className="flex items-baseline gap-2">
          <span className="text-foreground min-w-0 flex-1 wrap-anywhere">{step.title}</span>
          <span className="text-muted-foreground shrink-0 font-mono text-xs tabular-nums">
            {active ? <Spinner className="inline size-3" /> : ms(step.ms)}
          </span>
        </div>
      }
    >
      {step.body && (
        <div className="text-muted-foreground">
          <AgentMarkdown text={step.body} />
        </div>
      )}
      {(step.calls.length > 0 || step.reasoning.length > 0) && (
        <Task defaultOpen={false}>
          <TaskTrigger title="">
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs"
            >
              <ChevronRight className="size-3 transition-transform group-data-[state=open]:rotate-90" />
              {step.calls.length > 0 &&
                `${step.calls.length} ${step.calls.length === 1 ? 'command' : 'commands'}`}
              {failed > 0 && <span className="text-stop">, {failed} failed</span>}
              {step.reasoning.length > 0 && (step.calls.length > 0 ? ', reasoning' : 'Reasoning')}
            </button>
          </TaskTrigger>
          <TaskContent className="[&>div]:mt-1.5 [&>div]:space-y-0.5 [&>div]:border-l [&>div]:pl-3">
            {step.reasoning.map((text, i) => (
              <TaskItem key={i} className="text-xs leading-relaxed whitespace-pre-wrap italic">
                {text}
              </TaskItem>
            ))}
            {step.calls.map((entry) => (
              <Command key={entry.id} entry={entry} />
            ))}
          </TaskContent>
        </Task>
      )}
    </ChainOfThoughtStep>
  );
};

/** One turn as steps: what was asked, then each thing the agent said it was doing. */
export const Run = memo(({ turn }: { turn: TurnWithEntries }) => {
  const steps = useMemo(() => stepsOf(turn), [turn]);
  const running = turn.outcome == null;
  const [first = '', ...rest] = turn.message.split('\n');
  return (
    <section className="border-b px-4 py-3">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span className="text-foreground font-mono text-sm tabular-nums">
          {clock(turn.startedAt)}
        </span>
        <ToneBadge tone={outcomeTone(turn.outcome)}>
          {running && <Spinner className="size-3" />}
          {turn.outcome ?? 'running'}
        </ToneBadge>
        <span className="text-muted-foreground tabular-nums">
          {turn.endedAt != null && `${ms(turn.endedAt - turn.startedAt)} · `}
          {compact(turn.inputTokens)} tokens in · {compact(turn.outputTokens)} out
        </span>
      </header>
      <Collapsible className="mt-1.5">
        <CollapsibleTrigger
          disabled={rest.length === 0}
          className={cn(
            'group flex w-full items-start gap-1 text-left text-sm',
            rest.length > 0 && 'hover:text-foreground',
          )}
        >
          {rest.length > 0 && (
            <ChevronRight className="text-muted-foreground mt-1 size-3 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
          )}
          <span className="min-w-0 wrap-anywhere">
            <span className="text-muted-foreground">Asked: </span>
            {first}
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <pre className="text-muted-foreground mt-1 pl-4 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
            {rest.join('\n')}
          </pre>
        </CollapsibleContent>
      </Collapsible>
      {steps.length > 0 && (
        <ChainOfThought defaultOpen className="mt-3">
          <ChainOfThoughtContent className="mt-0 space-y-2.5">
            {steps.map((step, i) => (
              <StepRow key={step.key} step={step} active={running && i === steps.length - 1} />
            ))}
          </ChainOfThoughtContent>
        </ChainOfThought>
      )}
      {turn.error && <p className="text-stop mt-2 text-sm wrap-anywhere">{turn.error}</p>}
    </section>
  );
});

/** Whether a turn mentions the text: in what was asked, a step, or a command and its output. */
export const runMatches = (turn: TurnWithEntries, query: string) => {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (turn.message.toLowerCase().includes(q)) return true;
  return turn.entries.some(
    (e) =>
      e.text?.toLowerCase().includes(q) ||
      e.result?.toLowerCase().includes(q) ||
      JSON.stringify(e.params ?? '')
        .toLowerCase()
        .includes(q),
  );
};
