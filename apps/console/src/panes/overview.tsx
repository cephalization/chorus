import { useQuery } from '@rocicorp/zero/react';
import { Bot, Radio } from 'lucide-react';
import { Blank, BlankItem } from '@/components/blank';
import { Sparkline } from '@/components/charts';
import { Columns, Facts, Page, Stack, StatGrid } from '@/components/layout';
import { NewSession } from '@/components/new-session';
import { Panel, Stat } from '@/components/stat';
import { Dot, ToneBadge } from '@/components/status';
import { Timeline } from '@/components/timeline';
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
import { bytes, compact, ms, percent } from '@/lib/format';
import { Elapsed } from '@/lib/time';
import { useCounters, useMeasures, useRuntime } from '@/zero/hooks';
import { queries } from '@/zero/queries';
import type { Session } from '@/zero/schema';
import { useWorkspace } from '@/workspace/store';

const LiveSession = ({ session }: { session: Session }) => {
  const people = Object.values(session.participants);
  const { open } = useWorkspace();
  return (
    <Item variant="outline" asChild>
      <button
        type="button"
        className="text-left"
        onClick={() => open({ kind: 'session', id: session.id })}
      >
        <ItemMedia variant="icon">
          <Radio className="text-live" />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>
            {session.roomId || session.id}
            <span className="text-muted-foreground font-normal">
              <Elapsed since={session.startedAt} />
            </span>
          </ItemTitle>
          <ItemDescription>
            {session.speaking
              ? `Playing: “${session.speaking}”`
              : `${people.join(', ') || 'Nobody'} in the room · ${session.utterances} lines transcribed, ${session.said} replies`}
          </ItemDescription>
        </ItemContent>
        <ItemActions>{session.speaking && <ToneBadge tone="live">playing</ToneBadge>}</ItemActions>
      </button>
    </Item>
  );
};

const Process = () => {
  const [rows] = useQuery(queries.samples({ limit: 150 }));
  const samples = [...rows].reverse();
  const last = samples.at(-1);
  const { open } = useWorkspace();
  return (
    <Panel
      title="Process"
      action={
        <Button
          variant="link"
          size="sm"
          className="h-auto p-0"
          onClick={() => open({ kind: 'system' })}
        >
          Details
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {(
          [
            ['CPU', 'cpu', 'live', (v: number) => percent(v)],
            ['Memory', 'rss', 'info', (v: number) => bytes(v)],
            ['Event loop delay', 'lag', 'warn', (v: number) => ms(v)],
          ] as const
        ).map(([label, key, tone, format]) => (
          <div key={key} className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between text-sm">
              <span className="text-muted-foreground">{label}</span>
              <span className="font-mono text-xs tabular-nums">
                {last ? format(last[key]) : '–'}
              </span>
            </div>
            <Sparkline
              points={samples.map((s) => ({ t: s.t, value: s[key] }))}
              tone={tone}
              label={label}
              format={format}
              className="h-10"
            />
          </div>
        ))}
      </div>
    </Panel>
  );
};

export const Overview = () => {
  const runtime = useRuntime();
  const counters = useCounters();
  const { open } = useWorkspace();
  const [live] = useQuery(queries.sessions.live());
  const [agents] = useQuery(queries.agents());
  const [events] = useQuery(queries.events({ limit: 60 }));
  const response = useMeasures('response', 120);
  const classifier = useMeasures('turnClassifier', 120);
  const heard = counters.get('utterances');
  const said = counters.get('said');
  const people = live.reduce((n, s) => n + Object.keys(s.participants).length, 0);

  return (
    <Page>
      <StatGrid>
        <Stat
          label="Live sessions"
          value={live.length}
          loading={counters.loading}
          hint={`${people} ${people === 1 ? 'person' : 'people'} in rooms · ${compact(counters.get('sessions'))} sessions recorded`}
        />
        <Stat
          label="Lines transcribed"
          value={compact(heard)}
          loading={counters.loading}
          hint={`${compact(said)} replies played · ${compact(counters.get('noise'))} clips discarded as noise`}
        />
        <Stat
          label="Time to first word"
          value={response.p50 === null ? '–' : ms(response.p50)}
          hint={`p95 ${ms(response.p95)} over the last ${response.count} replies`}
          spark={
            <Sparkline
              points={response.points}
              tone="live"
              label="First word"
              format={ms}
              className="h-10"
            />
          }
        />
        <Stat
          label="Reply classifier"
          value={classifier.p50 === null ? '–' : ms(classifier.p50)}
          hint={`p95 ${ms(classifier.p95)} · ${runtime?.classifier ?? '–'}`}
          spark={
            <Sparkline
              points={classifier.points}
              tone="info"
              label="Reply classifier"
              format={ms}
              className="h-10"
            />
          }
        />
      </StatGrid>

      <Columns>
        <Stack>
          <Panel title="Live now">
            {live.length ? (
              <ItemGroup className="gap-2">
                {live.map((session) => (
                  <LiveSession key={session.id} session={session} />
                ))}
              </ItemGroup>
            ) : (
              <BlankItem icon={Radio} title="No live sessions" action={<NewSession />}>
                Run <code className="font-mono">/join</code> in a voice channel, or create a session
                here.
              </BlankItem>
            )}
          </Panel>
          <Panel
            title="Activity"
            description="Everything the runtime did, newest first"
            flush
            action={
              <Button
                variant="link"
                size="sm"
                className="h-auto p-0"
                onClick={() => open({ kind: 'activity' })}
              >
                More
              </Button>
            }
          >
            {events.length ? (
              <div className="h-96 overflow-y-auto">
                <Timeline events={events} />
              </div>
            ) : (
              <Blank icon={Radio} title="Nothing yet" />
            )}
          </Panel>
        </Stack>

        <Stack>
          <Panel title="Agents">
            {agents.length ? (
              <ItemGroup className="gap-2">
                {agents.map((agent) => (
                  <Item key={agent.name} variant="outline" size="sm" asChild>
                    <button
                      type="button"
                      className="text-left"
                      onClick={() => open({ kind: 'agent', name: agent.name })}
                    >
                      <ItemMedia variant="icon">
                        <Bot />
                      </ItemMedia>
                      <ItemContent>
                        <ItemTitle className="capitalize">{agent.name}</ItemTitle>
                        <ItemDescription>
                          {compact(agent.turns)} turns · {compact(agent.toolCalls)} tool calls
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions>
                        <ToneBadge
                          tone={agent.status === 'idle' ? 'muted' : 'info'}
                          className="gap-1.5"
                        >
                          <Dot
                            tone={agent.status === 'idle' ? 'muted' : 'info'}
                            pulse={agent.status !== 'idle'}
                          />
                          {agent.status}
                        </ToneBadge>
                      </ItemActions>
                    </button>
                  </Item>
                ))}
              </ItemGroup>
            ) : (
              <BlankItem icon={Bot} title="No agent turns yet" size="sm">
                Listed after the first turn.
              </BlankItem>
            )}
          </Panel>
          <Panel title="Totals" description="Since the database was created">
            <Facts
              rows={[
                ['Answered', heard ? percent(said / heard) + ' of lines' : '–'],
                ['Replies interrupted', compact(counters.get('interrupted'))],
                ['Tokens in', compact(counters.get('tokens:in'))],
                ['Tokens out', compact(counters.get('tokens:out'))],
              ]}
            />
          </Panel>
          <Process />
        </Stack>
      </Columns>
    </Page>
  );
};
