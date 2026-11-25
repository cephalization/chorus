// End-to-end without a voice host: real classifier and model, and a fake room that prints the speech it is sent.
//   LLM_API_KEY=… TYPESAFE_API_KEY=… node packages/agent/scripts/demo.ts
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Floor, Inbox, InboxFeed, Speaker, publishing } from '@chorus/conversations';
import { VoiceOutput } from '@chorus/core';
import { TextToSpeech } from '@chorus/speech';
import { ConfigProvider, Effect, Layer } from 'effect';
import {
  AgentModels,
  AgentRuntime,
  ClassifierLive,
  Sandbox,
  WorkerEnvironment,
} from '../src/index.ts';

const home = mkdtempSync(join(tmpdir(), 'chorus-demo-'));
const t0 = Date.now();
const at = () => `${String(Date.now() - t0).padStart(6)}ms`;

const Room = Layer.mergeAll(
  Layer.succeed(
    TextToSpeech,
    TextToSpeech.of({ synthesize: (text) => Effect.succeed(new TextEncoder().encode(text)) }),
  ),
  Layer.succeed(
    VoiceOutput,
    VoiceOutput.of({
      // "Playing" a clip takes as long as saying it would (about 15 characters a second).
      play: (_session, clip) => {
        const text = new TextDecoder().decode(clip);
        console.log(`${at()}  CHORUS SAYS: ${text}`);
        return Effect.sleep(`${Math.round((text.length / 15) * 1000)} millis`);
      },
      stop: () => Effect.void,
      isPlaying: () => false,
    }),
  ),
);

const app = AgentRuntime.pipe(
  Layer.provide(WorkerEnvironment),
  Layer.provideMerge(Speaker.layer),
  Layer.provideMerge(
    Layer.mergeAll(publishing(Inbox.files), Floor.layer, Sandbox.justBash, ClassifierLive, Room),
  ),
  Layer.provideMerge(InboxFeed.layer),
  Layer.provide(AgentModels.layer),
  Layer.provide(
    Layer.succeed(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnvRecord({ ...process.env, CHORUS_HOME: home } as Record<string, string>),
    ),
  ),
);

const script: ReadonlyArray<readonly [speaker: string, text: string, pauseMs: number]> = [
  ['Sam', 'Hey Coral, what is the capital of Australia?', 7_000],
  ['Alex', 'Did you remember to feed the dog this morning?', 5_000],
  ['Sam', 'And roughly how many people live there?', 9_000],
  [
    'Sam',
    'Coral, can you look up what the latest release of the Bun runtime is, and what changed in it?',
    60_000,
  ],
];

const program = Effect.gen(function* () {
  const inbox = yield* Inbox;
  yield* inbox.append('s1', { type: 'session_started', t: Date.now(), host: 'demo', roomId: 'r' });
  for (const [speaker, text, pauseMs] of script) {
    console.log(`${at()}  ${speaker}: ${text}`);
    yield* inbox.append('s1', {
      type: 'utterance',
      t: Date.now(),
      speakerId: speaker.toLowerCase(),
      speaker,
      text,
      voicedMs: 2_000,
    });
    yield* Effect.sleep(`${pauseMs} millis`);
  }
  console.log('\n--- /conversations/s1.jsonl');
  console.log(readFileSync(join(home, 'conversations', 's1.jsonl'), 'utf8'));
  for (const f of readdirSync(join(home, 'notes'))) {
    console.log(`--- /notes/${f}\n${readFileSync(join(home, 'notes', f), 'utf8')}`);
  }
});

Effect.runPromise(program.pipe(Effect.provide(app))).then(
  () => process.exit(0),
  (e) => (console.error(e), process.exit(1)),
);
