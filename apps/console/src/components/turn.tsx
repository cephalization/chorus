import { ChevronRight, Globe, MessageSquare, Search, Send, Terminal, Wrench } from 'lucide-react';
import { memo } from 'react';
import { AgentMarkdown } from '@/components/markdown';
import { ToneBadge, outcomeTone } from '@/components/status';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Spinner } from '@/components/ui/spinner';
import { clock, compact, ms } from '@/lib/format';
import type { Entry, Turn } from '@/zero/schema';

export type TurnWithEntries = Turn & { readonly entries: ReadonlyArray<Entry> };

const ICONS = {
  bash: Terminal,
  respond: MessageSquare,
  handoff: Send,
  web_search: Search,
  web_fetch: Globe,
} as const;

/** The one argument worth showing on the collapsed row. */
const headline = (entry: Entry) => {
  const p = (entry.params ?? {}) as Record<string, unknown>;
  const value = p.command ?? p.text ?? p.url ?? p.query ?? p.summary;
  return typeof value === 'string' ? value : JSON.stringify(entry.params ?? {});
};

const Block = ({ label, text }: { label: string; text: string }) => (
  <div className="min-w-0">
    <div className="text-muted-foreground mb-1 text-xs">{label}</div>
    <pre className="bg-muted max-h-64 overflow-auto rounded-md p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
      {text}
    </pre>
  </div>
);

const ToolCall = ({ entry }: { entry: Entry }) => {
  const Icon = ICONS[entry.name as keyof typeof ICONS] ?? Wrench;
  const pending = entry.result === null;
  return (
    <Collapsible className="rounded-md border">
      <CollapsibleTrigger className="hover:bg-accent/50 group flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm">
        <ChevronRight className="text-muted-foreground size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
        <Icon className="text-info size-4 shrink-0" />
        <span className="shrink-0 font-medium">{entry.name}</span>
        <span className="text-muted-foreground min-w-0 flex-1 truncate font-mono text-xs">
          {headline(entry)}
        </span>
        {entry.failed && <ToneBadge tone="stop">failed</ToneBadge>}
        {pending ? (
          <Spinner className="size-3.5" />
        ) : (
          <span className="text-muted-foreground shrink-0 font-mono text-xs tabular-nums">
            {ms(entry.ms)}
          </span>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-3 border-t p-3">
        <Block label="Called with" text={JSON.stringify(entry.params, null, 2)} />
        {entry.result !== null && <Block label="Returned" text={entry.result ?? ''} />}
      </CollapsibleContent>
    </Collapsible>
  );
};

/** One agent turn: its prompt, the model output, and the tool calls. */
export const TurnCard = memo(({ turn }: { turn: TurnWithEntries }) => {
  const [first = '', ...rest] = turn.message.split('\n');
  const running = turn.outcome == null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <span className="font-mono tabular-nums">{clock(turn.startedAt)}</span>
          <ToneBadge tone={outcomeTone(turn.outcome)}>
            {running && <Spinner className="size-3" />}
            {turn.outcome ?? 'running'}
          </ToneBadge>
        </CardTitle>
        <CardDescription className="text-xs">
          {turn.endedAt != null && `${ms(turn.endedAt - turn.startedAt)} · `}
          {compact(turn.inputTokens)} tokens in · {compact(turn.outputTokens)} out
        </CardDescription>
        <CardAction className="text-muted-foreground font-mono text-xs">
          {turn.id.split('-').slice(1).join('-')}
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Collapsible className="border-info/40 border-l-2 pl-3">
          <div className="text-muted-foreground text-xs">Prompt</div>
          <p className="text-sm leading-relaxed wrap-anywhere">{first}</p>
          {rest.length > 0 && (
            <>
              <CollapsibleContent>
                <pre className="text-muted-foreground mt-1 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
                  {rest.join('\n')}
                </pre>
              </CollapsibleContent>
              <CollapsibleTrigger className="text-muted-foreground hover:text-foreground group mt-1 inline-flex items-center gap-1 text-xs">
                <ChevronRight className="size-3 transition-transform group-data-[state=open]:rotate-90" />
                {rest.length} more {rest.length === 1 ? 'line' : 'lines'}
              </CollapsibleTrigger>
            </>
          )}
        </Collapsible>
        {turn.entries.map((entry) =>
          entry.kind === 'tool' ? (
            <ToolCall key={entry.id} entry={entry} />
          ) : entry.kind === 'reasoning' ? (
            <p
              key={entry.id}
              className="text-muted-foreground text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere italic"
            >
              {entry.text}
            </p>
          ) : (
            <AgentMarkdown key={entry.id} text={entry.text ?? ''} />
          ),
        )}
        {turn.error && <p className="text-stop text-sm wrap-anywhere">{turn.error}</p>}
      </CardContent>
    </Card>
  );
});
