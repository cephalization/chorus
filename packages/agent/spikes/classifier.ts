// Spike: Jev as the line classifier, through Effect's provider-neutral DecisionModel.
import { TypeSafeClient, TypeSafeDecisionModel } from '@effect/ai-typesafe';
import { Effect, Layer, Schema } from 'effect';
import { Decision, DecisionModel } from 'effect/ai';
import { FetchHttpClient } from 'effect/http';

const Line = Schema.Struct({ speaker: Schema.String, text: Schema.String });
const Turn = Decision.make({
  input: Schema.Struct({
    agent: Schema.String,
    occupants: Schema.Number,
    transcript: Schema.Array(Line),
  }),
  decisions: {
    complete: Decision.probability({
      instructions:
        'The final line of `transcript` is a complete thought; the speaker has finished and is not trailing off mid-sentence.',
    }),
    wantsReply: Decision.probability({
      instructions:
        'The final line of `transcript` is directed at `agent`, or the people in the call would expect `agent` to reply to it.',
    }),
    needsResearch: Decision.probability({
      instructions:
        'Answering the final line of `transcript` well requires looking something up or doing work beyond conversation.',
    }),
  },
});
const Overlap = Decision.make({
  input: Schema.Struct({ agent: Schema.String, agentSaying: Schema.String, said: Line }),
  decisions: {
    kind: Decision.classify({
      instructions: '`agent` is speaking `agentSaying` aloud right now. Classify what `said` is.',
      criteria: {
        interrupt:
          'Wants the agent to stop or yield: stop/wait/no, a correction, a new question, or taking the floor.',
        backchannel:
          'A short acknowledgement or reaction (yeah, mhm, haha, right, ok) that does not ask the agent to stop.',
        other: 'Side conversation with someone else that is not about the agent.',
      },
    }),
  },
});

const cases = [
  ['addressed question', [{ speaker: 'Sam', text: 'Coral, what year did the Berlin wall fall?' }]],
  [
    'side talk',
    [
      { speaker: 'Sam', text: 'Did you feed the dog?' },
      { speaker: 'Alex', text: 'Yeah, this morning.' },
    ],
  ],
  ['trailing off', [{ speaker: 'Sam', text: 'Hey Coral, so I was wondering if you could, um' }]],
  [
    'research',
    [
      {
        speaker: 'Sam',
        text: 'Coral can you find the latest Node release notes and tell me what changed?',
      },
    ],
  ],
] as const;

const program = Effect.gen(function* () {
  for (const [name, transcript] of cases) {
    const t = Date.now();
    const r = yield* DecisionModel.decide(Turn, {
      input: { agent: 'Coral', occupants: 3, transcript },
    });
    const a = r.answers;
    console.log(
      `${name.padEnd(20)} ${String(Date.now() - t).padStart(4)}ms complete=${a.complete.probability.toFixed(2)} wantsReply=${a.wantsReply.probability.toFixed(2)} research=${a.needsResearch.probability.toFixed(2)} tokens=${r.usage.inputTokens} model=${r.modelId}`,
    );
  }
  for (const text of [
    'mm-hmm, yeah',
    'wait wait, stop, that is wrong',
    'Alex did you see the game last night',
  ]) {
    const t = Date.now();
    const r = yield* DecisionModel.decide(Overlap, {
      input: {
        agent: 'Coral',
        agentSaying: 'The Berlin wall fell in nineteen eighty nine, after',
        said: { speaker: 'Sam', text },
      },
    });
    const k = r.answers.kind;
    console.log(`overlap "${text}" ${Date.now() - t}ms -> ${k.label}`, JSON.stringify(k));
  }
});

Effect.runPromise(
  program.pipe(
    Effect.provide(
      TypeSafeDecisionModel.layer({ model: 'jev-latest' }).pipe(
        Layer.provide(TypeSafeClient.layerConfig()),
        Layer.provide(FetchHttpClient.layer),
      ),
    ),
  ),
).catch((e) => (console.error(String(e).slice(0, 2000)), process.exit(1)));
