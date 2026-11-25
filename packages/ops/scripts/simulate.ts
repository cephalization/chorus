/**
 * A made-up room recorded like a real one, for working on the console without a voice host or
 * any keys. It needs the database and sync services from docker-compose.dev.yml:
 *
 *   docker compose -f docker-compose.dev.yml up -d
 *   node packages/ops/scripts/simulate.ts
 */
import { mkdir, mkdtemp, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeRuntime } from '@effect/platform-node';
import { InboxFeed, type ConversationEvent } from '@chorus/conversations';
import { Activity } from '@chorus/core';
import { ConfigProvider, Effect, Layer, PubSub } from 'effect';
import { Ops } from '../src/index.ts';

const home = await mkdtemp(join(tmpdir(), 'chorus-sim-'));
await mkdir(join(home, 'conversations'), { recursive: true });
await mkdir(join(home, 'notes'), { recursive: true });
await writeFile(
  join(home, 'notes/people.md'),
  '# People\n\n- **Sam** prefers short answers.\n- **Riley** is planning a trip to Lisbon in May.\n',
);

const rand = (min: number, max: number) => min + Math.random() * (max - min);
const pick = <A>(items: ReadonlyArray<A>) => items[Math.floor(Math.random() * items.length)]!;

const script = [
  { speaker: 'Sam', text: 'Coral, what is the tallest mountain in Portugal?', to: 0.95 },
  { speaker: 'Riley', text: 'I think we should book the flights this week.', to: 0.08 },
  { speaker: 'Sam', text: 'Yeah, prices go up in April.', to: 0.05 },
  { speaker: 'Riley', text: 'Coral, can you note that I want a window seat?', to: 0.97 },
  { speaker: 'Sam', text: 'How long is the flight to Lisbon?', to: 0.55 },
  { speaker: 'Riley', text: 'Could you look up what the weather is like there in May?', to: 0.8 },
];
const answers = [
  'Mount Pico, in the Azores. It is about 2,351 metres.',
  'Noted. Window seat for Riley.',
  'About seven hours from New York. Shorter from most of Europe.',
  'Checking now. I will tell you in a moment.',
];

const program = Effect.gen(function* () {
  const feed = yield* InboxFeed;
  const activity = yield* Activity;
  const sessionId = `sim-${Date.now().toString(36)}`;
  const file = join(home, 'conversations', `${sessionId}.jsonl`);
  const record = (event: ConversationEvent) =>
    Effect.promise(() => appendFile(file, `${JSON.stringify(event)}\n`)).pipe(
      Effect.andThen(PubSub.publish(feed, { conversationId: sessionId, event })),
    );
  // Let the feed's subscriber attach first, as it has in a real boot.
  yield* Effect.sleep('500 millis');
  yield* record({ type: 'session_started', t: Date.now(), host: 'sim', roomId: 'lounge' });
  for (const [id, name] of [
    ['u1', 'Sam'],
    ['u2', 'Riley'],
  ] as const) {
    yield* record({ type: 'participant_joined', t: Date.now(), participantId: id, name });
  }

  let turn = 0;
  while (true) {
    for (const line of script) {
      yield* Effect.sleep(`${Math.round(rand(1500, 4000))} millis`);
      activity.emit({ type: 'speech', t: Date.now(), kind: 'stt', ms: rand(90, 260), ok: true });
      if (Math.random() < 0.2) {
        activity.emit({
          type: 'noise',
          t: Date.now(),
          sessionId,
          reason: pick(['filler', 'echo']),
        });
      }
      yield* record({
        type: 'utterance',
        t: Date.now(),
        speakerId: line.speaker === 'Sam' ? 'u1' : 'u2',
        speaker: line.speaker,
        text: line.text,
        voicedMs: Math.round(rand(900, 3200)),
        occupants: 3,
      });
      yield* Effect.sleep(`${Math.round(rand(70, 130))} millis`);
      const decision = line.to >= 0.7 ? 'reply' : line.to >= 0.3 ? 'maybe' : 'ignore';
      activity.emit({
        type: 'classification',
        t: Date.now(),
        sessionId,
        classifier: 'turn',
        decision,
        ms: rand(70, 130),
        speaker: line.speaker,
        text: line.text,
        verdict: {
          complete: rand(0.8, 1),
          namesAgent: line.text.includes('Coral') ? rand(0.9, 1) : rand(0, 0.1),
          toAgent: line.to,
          toSomeoneElse: 1 - line.to,
          expectsResponse: rand(0.5, 1),
          answersAgent: rand(0, 0.2),
          onAgentTopic: rand(0.2, 0.8),
          needsResearch: line.text.includes('look up') ? 0.9 : rand(0, 0.3),
        },
      });
      if (decision === 'ignore') continue;

      const id = `speaker-${++turn}`;
      const at = () => ({ t: Date.now(), agent: 'speaker', turn: id });
      activity.emit({
        type: 'agent_turn_started',
        ...at(),
        message: `${line.speaker} said: ${JSON.stringify(line.text)}\nConversation ${sessionId} (/conversations/${sessionId}.jsonl), new lines: …`,
      });
      const thought = `${line.speaker} asked me directly. I should check my notes first, then answer **briefly**.`;
      for (const word of thought.split(/(?<= )/)) {
        yield* Effect.sleep('35 millis');
        activity.emit({ type: 'agent_text', ...at(), kind: 'text', delta: word });
      }
      activity.emit({
        type: 'agent_tool_call',
        ...at(),
        id: `${id}-a`,
        name: 'bash',
        params: { command: 'cat /notes/people.md | head -20' },
      });
      yield* Effect.sleep('120 millis');
      activity.emit({
        type: 'agent_tool_result',
        ...at(),
        id: `${id}-a`,
        name: 'bash',
        result: '# People\n\n- **Sam** prefers short answers.',
        failed: false,
      });
      const answer = pick(answers);
      activity.emit({
        type: 'agent_tool_call',
        ...at(),
        id: `${id}-b`,
        name: 'respond',
        params: { sessionId, text: answer },
      });
      activity.emit({ type: 'speech', t: Date.now(), kind: 'tts', ms: rand(80, 190), ok: true });
      yield* Effect.sleep(`${Math.round(rand(300, 700))} millis`);
      activity.emit({ type: 'speaking', t: Date.now(), sessionId, text: answer });
      yield* Effect.sleep(`${Math.round(rand(1500, 2600))} millis`);
      const interrupted = Math.random() < 0.15;
      yield* record({
        type: 'said',
        t: Date.now(),
        text: answer,
        ...(interrupted ? { interrupted: true as const } : {}),
      });
      activity.emit({
        type: 'agent_tool_result',
        ...at(),
        id: `${id}-b`,
        name: 'respond',
        result: interrupted
          ? `Interrupted. Only this was heard: "${answer}"`
          : `Spoken: "${answer}"`,
        failed: false,
      });
      activity.emit({
        type: 'agent_usage',
        ...at(),
        inputTokens: Math.round(rand(900, 2400)),
        outputTokens: Math.round(rand(40, 160)),
      });
      activity.emit({
        type: 'agent_done',
        ...at(),
        outcome: interrupted ? 'interrupted' : 'done',
        ms: rand(900, 3200),
      });
      yield* Effect.promise(() =>
        appendFile(
          join(home, 'notes/log.md'),
          `- ${new Date().toISOString()} answered ${line.speaker}\n`,
        ),
      );
    }
  }
});

const Config = Layer.succeed(
  ConfigProvider.ConfigProvider,
  ConfigProvider.fromEnv({
    env: {
      OPS_PORT: '8090',
      OPS_DATABASE_URL: 'postgres://postgres:chorus@127.0.0.1:5433/chorus',
      LLM_API_KEY: 'sim',
      ...process.env,
      CHORUS_HOME: home,
    },
  }),
);

NodeRuntime.runMain(
  Layer.launch(
    Layer.mergeAll(
      Ops.server({ counters: () => ({ voicePackets: Math.round(performance.now()) }) }),
      Layer.effectDiscard(Effect.forkScoped(program)),
    ).pipe(Layer.provide([InboxFeed.layer, Ops.activity]), Layer.provide(Config)),
  ),
);
