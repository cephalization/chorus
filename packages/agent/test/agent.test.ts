import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Floor, Inbox, InboxFeed, Speaker, publishing } from '@chorus/conversations';
import {
  Activity,
  Integrations,
  Secrets,
  SessionMaker,
  VoiceOutput,
  type ActivityEvent,
  type SecretsTaken,
} from '@chorus/core';
import { TextToSpeech } from '@chorus/speech';
import { ConfigProvider, Effect, Layer, Redacted, Stream } from 'effect';
import { AiError, DecisionModel, LanguageModel, type Response } from 'effect/ai';
import { describe, expect, it } from 'vite-plus/test';
import {
  AgentModels,
  AgentRuntime,
  refsOf,
  titleFor,
  attendance,
  ClaudeCode,
  CodexSessions,
  Classifier,
  Sandbox,
  WorkerEnvironment,
  addresses,
  decideOverlap,
  decideReply,
  isStopPhrase,
  readNote,
  stringFields,
  type ClaudeCodeSessionOptions,
  type CodexSessionOptions,
  type TurnVerdict,
} from '../src/index.ts';

const config = (env: Record<string, string> = {}) =>
  Layer.succeed(ConfigProvider.ConfigProvider, ConfigProvider.fromEnvRecord(env));

describe('stringFields', () => {
  const read = (fragments: string[]) => {
    const out: Record<string, string> = {};
    const ended: string[] = [];
    const feed = stringFields({
      onChunk: (field, chunk) => void (out[field] = (out[field] ?? '') + chunk),
      onEnd: (field) => void ended.push(field),
    });
    for (const f of fragments) feed(f);
    return { out, ended };
  };

  it('reads top-level strings from any fragmentation, decoding escapes', () => {
    const json = JSON.stringify({
      sessionId: 's-1',
      meta: { text: 'nested, ignored', list: ['"x"', { text: 'no' }] },
      n: 3,
      text: 'He said "hi".\nTab\there é \\ done',
    }).replace('é', '\\u00e9');
    const expected = { sessionId: 's-1', text: 'He said "hi".\nTab\there é \\ done' };
    for (const size of [1, 2, 3, 7, json.length]) {
      const fragments = json.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g'))!;
      const { out, ended } = read(fragments);
      expect(out).toEqual(expected);
      expect(ended).toEqual(['sessionId', 'text']);
    }
  });

  it('reports text before the value is finished', () => {
    const { out, ended } = read(['{"text":"Hello the', 're. How']);
    expect(out).toEqual({ text: 'Hello there. How' });
    expect(ended).toEqual([]);
  });
});

describe('Classifier', () => {
  const transcript = [{ speaker: 'Sam', text: 'hey co ral, are you there' }];
  const verdict = (v: Partial<TurnVerdict>): TurnVerdict => ({
    complete: 0.95,
    namesAgent: 0.02,
    toAgent: 0.1,
    toSomeoneElse: 0.1,
    expectsResponse: 0.98,
    answersAgent: 0.02,
    onAgentTopic: 0.05,
    needsResearch: 0.1,
    ...v,
  });
  const cold = { named: false, engaged: false, oneOnOne: false, sameSpeaker: false };

  it('recognises a stop phrase only when it is the whole line', () => {
    const phrases = ['stop', 'hold on', "that's enough"];
    const stop = (text: string) => isStopPhrase('Coral', text, phrases);
    expect(stop('Stop.')).toBe(true);
    expect(stop('Okay Coral, stop please!')).toBe(true);
    expect(stop("No no, that's enough")).toBe(true);
    expect(stop('hold on')).toBe(true);
    expect(stop('stop by the shop on the way')).toBe(false);
    expect(stop("I can't stop laughing")).toBe(false);
    expect(stop('Coral?')).toBe(false);
  });

  it('decides replies from the atomic answers and what the code knows', () => {
    // Called by name, exactly or as the model heard it.
    expect(decideReply(verdict({ toAgent: 0.98 }), { ...cold, named: true })).toBe('reply');
    expect(decideReply(verdict({ toAgent: 0.97, namesAgent: 0.9 }), cold)).toBe('reply');
    // The name while talking about the agent to someone else.
    expect(
      decideReply(verdict({ toAgent: 0.15, toSomeoneElse: 0.7 }), { ...cold, named: true }),
    ).toBe('ignore');
    // People talking to each other, even right after the agent spoke.
    expect(
      decideReply(verdict({ toAgent: 0.03, toSomeoneElse: 0.98 }), { ...cold, engaged: true }),
    ).toBe('ignore');
    // Aimed at the agent but nothing to answer: "oh right, yeah".
    expect(
      decideReply(verdict({ toAgent: 0.96, expectsResponse: 0.03 }), { ...cold, engaged: true }),
    ).toBe('ignore');
    // ...unless it answers what the agent asked, or trails off after its name.
    expect(
      decideReply(verdict({ toAgent: 0.98, expectsResponse: 0.3, answersAgent: 0.96 }), cold),
    ).toBe('reply');
    expect(
      decideReply(verdict({ toAgent: 0.98, expectsResponse: 0.3, complete: 0.02 }), {
        ...cold,
        named: true,
      }),
    ).toBe('reply');
    // Unnamed: sure only on topic while engaged, or when nobody else could be meant.
    const unnamed = verdict({ toAgent: 0.85 });
    expect(decideReply(unnamed, cold)).toBe('maybe');
    expect(decideReply(unnamed, { ...cold, engaged: true, sameSpeaker: true })).toBe('maybe');
    // Someone else changing the subject mid-exchange is talking to the other people.
    expect(decideReply(unnamed, { ...cold, engaged: true })).toBe('ignore');
    expect(
      decideReply(verdict({ toAgent: 0.85, onAgentTopic: 0.97 }), { ...cold, engaged: true }),
    ).toBe('reply');
    expect(decideReply(unnamed, { ...cold, oneOnOne: true })).toBe('reply');
    expect(decideReply(verdict({ toAgent: 0.4 }), cold)).toBe('ignore');
    expect(decideReply(verdict({ toAgent: 0.4 }), { ...cold, engaged: true })).toBe('maybe');
  });

  it('stops only for speech that wants a stop and is aimed at the agent', () => {
    expect(decideOverlap({ wantsStop: 0.96, toAgent: 0.95 })).toBe('stop');
    expect(decideOverlap({ wantsStop: 0.04, toAgent: 0.94 })).toBe('continue'); // mm-hmm
    expect(decideOverlap({ wantsStop: 0.69, toAgent: 0.16 })).toBe('continue'); // to someone else
  });

  it('heuristics: the name decides replies, length decides interruptions', async () => {
    expect(addresses('Coral', 'Hey, co-ral!')).toBe(true);
    const [turn, short, long] = await Effect.runPromise(
      Effect.gen(function* () {
        const classifier = yield* Classifier;
        const said = (text: string) => ({
          agent: 'Coral',
          agentSaying: '…',
          said: { speaker: 'Sam', text },
        });
        return [
          yield* classifier.turn({ agent: 'Coral', transcript }),
          yield* classifier.overlap(said('yeah')),
          yield* classifier.overlap(said('no wait stop')),
        ] as const;
      }).pipe(Effect.provide(Classifier.heuristic)),
    );
    expect(decideReply(turn, { ...cold, named: true })).toBe('reply');
    expect([decideOverlap(short), decideOverlap(long)]).toEqual(['continue', 'stop']);
  });

  it('heuristics: a change or a long investigation wants a session, a lookup does not', async () => {
    const own = (text: string) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const classifier = yield* Classifier;
          return yield* classifier.ownSession({ transcript: [{ speaker: 'Sam', text }] });
        }).pipe(Effect.provide(Classifier.heuristic)),
      );
    expect(await own('Coral, start implementing that')).toBe(1);
    expect(await own('Coral, fix the flaky login test')).toBe(1);
    expect(await own('Coral, what open issues are there in the chorus repo')).toBe(0);
    expect(await own('Coral, what is the address of the staging server')).toBe(0);
  });

  it('uses the decision model, and falls back to heuristics when it fails', async () => {
    let fail = false;
    const model = Layer.effect(
      DecisionModel.DecisionModel,
      DecisionModel.make({
        decide: ({ decisions }) =>
          fail
            ? Effect.fail(
                AiError.make({
                  module: 'test',
                  method: 'decide',
                  reason: new AiError.UnknownError({ description: 'down' }),
                }),
              )
            : Effect.succeed({
                usage: { inputTokens: 1, outputTokens: 0 },
                answers: Object.fromEntries(
                  Object.keys(decisions).map((key) => [
                    key,
                    { _tag: 'Probability' as const, probability: 0.25 },
                  ]),
                ),
              }),
      }),
    );
    const [answered, overlap, fallback] = await Effect.runPromise(
      Effect.gen(function* () {
        const classifier = yield* Classifier;
        const input = { agent: 'Coral', transcript };
        const answered = yield* classifier.turn(input);
        const overlap = yield* classifier.overlap({
          agent: 'Coral',
          agentSaying: '…',
          said: { speaker: 'Sam', text: 'no wait stop' },
        });
        fail = true;
        return [answered, overlap, yield* classifier.turn(input)] as const;
      }).pipe(Effect.provide(Classifier.decisionModel.pipe(Layer.provide(model)))),
    );
    expect(new Set(Object.values(answered))).toEqual(new Set([0.25]));
    expect(overlap).toEqual({ wantsStop: 0.25, toAgent: 0.25 });
    expect(fallback.toAgent).toBe(1);
  });
});

describe('attendance', () => {
  it('says who is in the conversation now, by name', () => {
    const joined = (participantId: string, name: string, t: number) =>
      ({ type: 'participant_joined', t, participantId, name }) as const;
    const spoke = (speakerId: string, speaker: string, t: number) =>
      ({ type: 'utterance', t, speakerId, speaker, text: 'hi', voicedMs: 0 }) as const;
    expect(attendance([])).toBe('');
    expect(attendance([joined('a', 'Sam', 1)])).toBe(' Sam is the only person here.');
    // Someone a host never announced is here once they speak; someone who left is not.
    const events = [
      joined('a', 'Sam', 1),
      joined('b', 'Ada', 2),
      spoke('c', 'Lin', 3),
      { type: 'participant_left', t: 4, participantId: 'b', name: 'Ada' } as const,
    ];
    expect(attendance(events)).toBe(' Here now: Sam, Lin (2 people).');
    // A session that ended and was opened again starts from nobody.
    expect(
      attendance([
        ...events,
        { type: 'session_ended', t: 5, reason: 'left' } as const,
        { type: 'session_started', t: 6, host: 'web', roomId: 'r', resumed: true } as const,
        joined('a', 'Sam', 7),
      ]),
    ).toBe(' Sam is the only person here.');
  });
});

describe('readNote', () => {
  it('reads a file under /notes and nothing else, whatever the path or links say', async () => {
    const home = mkdtempSync(join(tmpdir(), 'chorus-'));
    const outside = mkdtempSync(join(tmpdir(), 'chorus-outside-'));
    mkdirSync(join(home, 'notes/sub'), { recursive: true });
    mkdirSync(join(home, 'files'));
    writeFileSync(join(home, 'notes/a.md'), 'found it');
    writeFileSync(join(home, 'notes/long.md'), 'x'.repeat(50));
    writeFileSync(join(home, 'files/.env'), 'TOKEN=secret');
    writeFileSync(join(outside, 'secret'), 'RUNTIME=secret');
    symlinkSync(join(outside, 'secret'), join(home, 'notes/link.md'));
    symlinkSync(join(home, 'files/.env'), join(home, 'notes/env.md'));

    expect(await readNote(home, '/notes/a.md', 100)).toBe('found it');
    expect(await readNote(home, 'notes/a.md', 100)).toBe('found it');
    expect(await readNote(home, '/notes/long.md', 10)).toContain('40 more characters');
    for (const path of [
      '/files/.env',
      '/notes/link.md',
      '/notes/env.md',
      '/notes/../files/.env',
      '../../etc/hosts',
      '/notes/sub',
      '/notes',
      '/notes/missing.md',
    ]) {
      expect(await readNote(home, path, 100), path).toBeUndefined();
    }
  });
});

describe('Sandbox.justBash', () => {
  it('shares one confined workspace and survives concurrent commands', async () => {
    const home = mkdtempSync(join(tmpdir(), 'chorus-'));
    const results = await Effect.runPromise(
      Effect.gen(function* () {
        const sandbox = yield* Sandbox;
        yield* Effect.all(
          Array.from({ length: 12 }, (_, i) => sandbox.exec(`echo line-${i} >> /notes/log.txt`)),
          { concurrency: 'unbounded' },
        );
        return {
          lines: yield* sandbox.exec('wc -l < /notes/log.txt'),
          escape: yield* sandbox.exec('cat /../../etc/hosts'),
          json: yield* sandbox.exec(`echo '{"a":{"b":7}}' | jq .a.b`),
        };
      }).pipe(Effect.provide(Sandbox.justBash), Effect.provide(config({ CHORUS_HOME: home }))),
    );
    expect(results.lines.stdout.trim()).toBe('12');
    expect(results.escape.exitCode).not.toBe(0);
    expect(results.json.stdout.trim()).toBe('7');
    expect(readFileSync(join(home, 'notes', 'log.txt'), 'utf8').split('\n')).toHaveLength(13);
  });
});

/** A model that replays scripted rounds of stream parts, recording the prompts it was given. */
const scripted = (rounds: ReadonlyArray<ReadonlyArray<Response.StreamPartEncoded>>) => {
  const prompts: string[] = [];
  let round = 0;
  const layer = Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: () => Effect.succeed([]),
      streamText: ({ prompt }) => {
        prompts.push(JSON.stringify(prompt.content.at(-1)));
        return Stream.fromIterable(rounds[round++] ?? [finish('stop')]);
      },
    }),
  );
  return { layer, prompts };
};
const finish = (reason: 'stop' | 'tool-calls'): Response.StreamPartEncoded => ({
  type: 'finish',
  reason,
  usage: {
    inputTokens: { uncached: 1, total: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  },
});
const call = (id: string, name: string, params: object): Response.StreamPartEncoded[] => {
  const json = JSON.stringify(params);
  const mid = Math.ceil(json.length / 2);
  return [
    { type: 'tool-params-start', id, name },
    { type: 'tool-params-delta', id, delta: json.slice(0, mid) },
    { type: 'tool-params-delta', id, delta: json.slice(mid) },
    { type: 'tool-params-end', id },
    { type: 'tool-call', id, name, params },
    finish('tool-calls'),
  ];
};

describe('AgentRuntime', () => {
  const stack = (
    model: Layer.Layer<LanguageModel.LanguageModel>,
    home: string,
    heard: string[],
    clipMs = 0,
    more: {
      readonly env?: Record<string, string>;
      readonly classifier?: Layer.Layer<Classifier>;
      /** In place of `model`: what each agent runs on. */
      readonly models?: Layer.Layer<AgentModels>;
      /** A host that opens sessions for the agent. */
      readonly sessions?: Layer.Layer<never, never, Inbox>;
      /** The secret store, when the test has one. */
      readonly secrets?: Layer.Layer<never>;
    } = {},
  ) =>
    AgentRuntime.pipe(
      Layer.provide([
        WorkerEnvironment,
        more.models ?? AgentModels.fromLanguageModel.pipe(Layer.provide(model)),
      ]),
      Layer.provide(more.sessions ?? Layer.empty),
      Layer.provideMerge(Speaker.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          publishing(Inbox.memory),
          Floor.layer,
          Sandbox.justBash,
          more.classifier ?? Classifier.heuristic,
          Layer.succeed(
            TextToSpeech,
            TextToSpeech.of({ synthesize: (t) => Effect.succeed(new TextEncoder().encode(t)) }),
          ),
          Layer.succeed(
            VoiceOutput,
            VoiceOutput.of({
              play: (_s, clip) =>
                Effect.sync(() => void heard.push(new TextDecoder().decode(clip))).pipe(
                  Effect.andThen(Effect.sleep(`${clipMs} millis`)),
                ),
              stop: () => Effect.void,
              isPlaying: () => false,
            }),
          ),
        ),
      ),
      Layer.provideMerge(InboxFeed.layer),
      Layer.provide(more.secrets ?? Layer.empty),
      // Titles are written by a model, which the scripted models of most tests do not expect.
      Layer.provide(config({ CHORUS_HOME: home, AGENT_SESSION_TITLES: 'false', ...more.env })),
    );
  const say = (speaker: string, text: string) =>
    ({
      type: 'utterance',
      t: Date.now(),
      speakerId: speaker,
      speaker,
      text,
      voicedMs: 900,
    }) as const;

  it('starts a speaker turn only for lines classified reply or maybe, and speaks its respond call', async () => {
    const heard: string[] = [];
    const model = scripted([
      call('c1', 'respond', { sessionId: 's', text: 'It is noon. Anything else?' }),
      [finish('stop')],
    ]);
    const events = await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis'); // let the runtime subscribe
        yield* inbox.append('s', say('Alex', 'did you feed the dog'));
        yield* Effect.sleep('60 millis');
        expect(model.prompts).toEqual([]);
        yield* inbox.append('s', say('Sam', 'Coral, what time is it?'));
        yield* Effect.sleep('200 millis');
        return yield* inbox.read('s');
      }).pipe(Effect.provide(stack(model.layer, mkdtempSync(join(tmpdir(), 'chorus-')), heard))),
    );
    expect(heard).toEqual(['It is noon.', 'Anything else?']);
    expect(events.at(-1)).toMatchObject({ type: 'said', text: 'It is noon. Anything else?' });
    // The turn's prompt carried both unseen lines, and the tool result told the model what was heard.
    expect(model.prompts[0]).toContain('did you feed the dog');
    expect(model.prompts[0]).toContain('what time is it');
    expect(model.prompts[1]).toContain('Spoken: \\"It is noon. Anything else?\\"');
  });

  it('queues a typed line behind the reply in progress, and stops at once for a stop phrase or an interrupt', async () => {
    const heard: string[] = [];
    const activity: ActivityEvent[] = [];
    const reply = (id: string, text: string) => [
      call(id, 'respond', { sessionId: 's', text }),
      [finish('stop')],
    ];
    const model = scripted([
      ...reply('c1', 'First one. Second one. Third one.'),
      ...reply('c2', 'Typed answer.'),
      // A turn that is cut off never reaches its second round.
      reply('c3', 'Alpha one. Beta two. Gamma three. Delta four.')[0]!,
      reply('c4', 'Red one. Blue two. Green three. Gold four.')[0]!,
    ]);
    const events = await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');

        // Typed during a reply: the reply finishes, then the typed line is answered.
        yield* inbox.append('s', say('Sam', 'Coral, count to three'));
        yield* Effect.sleep('150 millis');
        yield* inbox.append('s', { ...say('Sam', 'Coral, one more thing'), typed: true });
        yield* Effect.sleep('600 millis');
        expect(heard).toEqual(['First one.', 'Second one.', 'Third one.', 'Typed answer.']);

        // A stop phrase during a reply: playback stops and nothing answers it.
        yield* inbox.append('s', say('Sam', 'Coral, the alphabet'));
        yield* Effect.sleep('150 millis');
        yield* inbox.append('s', say('Sam', 'Okay Coral, stop please'));
        yield* Effect.sleep('400 millis');
        expect(heard.slice(4)).toEqual(['Alpha one.', 'Beta two.']);

        // A host's stop button arrives as an interrupt event and does the same.
        yield* inbox.append('s', say('Sam', 'Coral, the colours'));
        yield* Effect.sleep('150 millis');
        yield* inbox.append('s', {
          type: 'interrupt',
          t: Date.now(),
          participantId: 'u1',
          name: 'Sam',
        });
        yield* Effect.sleep('400 millis');
        expect(heard.slice(6)).toEqual(['Red one.', 'Blue two.']);
        return yield* inbox.read('s');
      }).pipe(
        Effect.provide(
          stack(model.layer, mkdtempSync(join(tmpdir(), 'chorus-')), heard, 100).pipe(
            Layer.provide(Layer.succeed(Activity, { emit: (e) => void activity.push(e) })),
          ),
        ),
      ),
    );
    const said = events.filter((e) => e.type === 'said');
    expect(said.map((e) => e.interrupted ?? false)).toEqual([false, false, true, true]);
    // Every turn that started is reported as ended, the cut-off ones as interrupted.
    expect(activity.filter((e) => e.type === 'agent_turn_started')).toHaveLength(4);
    expect(activity.flatMap((e) => (e.type === 'agent_done' ? [e.outcome] : []))).toEqual([
      'done',
      'done',
      'interrupted',
      'interrupted',
    ]);
  });

  it('gives the speaker a shell over the shared workspace', async () => {
    const home = mkdtempSync(join(tmpdir(), 'chorus-'));
    const model = scripted([
      call('c1', 'bash', { command: 'echo remembered > /notes/a.md && cat /notes/a.md' }),
      [finish('stop')],
    ]);
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* Effect.sleep('20 millis');
        yield* (yield* Inbox).append('s', say('Sam', 'Coral, remember this'));
        yield* Effect.sleep('200 millis');
      }).pipe(Effect.provide(stack(model.layer, home, []))),
    );
    expect(readFileSync(join(home, 'notes', 'a.md'), 'utf8').trim()).toBe('remembered');
    expect(model.prompts[1]).toContain('remembered');
  });

  it('tells a speaker that ended its turn with text and no respond call that nobody heard it', async () => {
    const heard: string[] = [];
    const text = (id: string, delta: string): Response.StreamPartEncoded[] => [
      { type: 'text-start', id },
      { type: 'text-delta', id, delta },
      { type: 'text-end', id },
      finish('stop'),
    ];
    const model = scripted([
      // Told that nobody heard it, it calls the tool.
      text('t1', 'It is noon.'),
      call('c1', 'respond', { sessionId: 's', text: 'It is noon.' }),
      [finish('stop')],
      // Told, and it writes text again: text is never spoken, and it is not told twice.
      text('t2', 'It is one.'),
      text('t3', 'It is one o clock.'),
      // Notes before a respond call are not a missed reply.
      [
        ...text('t4', 'They want the time again.').slice(0, 3),
        ...call('c2', 'respond', { sessionId: 's', text: 'Two.' }),
      ],
      [finish('stop')],
    ]);
    await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        for (const line of ['Coral, the time', 'Coral, and now', 'Coral, and now again']) {
          yield* inbox.append('s', say('Sam', line));
          yield* Effect.sleep('200 millis');
        }
      }).pipe(Effect.provide(stack(model.layer, mkdtempSync(join(tmpdir(), 'chorus-')), heard))),
    );
    expect(heard).toEqual(['It is noon.', 'Two.']);
    expect(model.prompts.filter((p) => p.includes('no respond call'))).toHaveLength(2);
    expect(model.prompts).toHaveLength(7);
  });

  it('reminds the speaker where the conversation stands when its messages are cleared', async () => {
    const model = scripted([]);
    await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('s', say('Sam', 'Coral, the launch is on Friday'));
        yield* Effect.sleep('150 millis');
        yield* inbox.append('other', say('Ada', 'Coral, the budget is forty thousand'));
        yield* Effect.sleep('150 millis');
        yield* inbox.append('s', say('Sam', 'Coral, when is the launch'));
        yield* Effect.sleep('150 millis');
      }).pipe(
        Effect.provide(
          stack(model.layer, mkdtempSync(join(tmpdir(), 'chorus-')), [], 0, {
            env: { AGENT_MAX_HISTORY: '1' },
          }),
        ),
      ),
    );
    // The third turn starts from cleared messages, and is recapped from its own conversation.
    const third = model.prompts[2]!;
    expect(third).toContain('Where the conversation stands');
    expect(third).toContain('the launch is on Friday');
    expect(third).not.toContain('forty thousand');
  });

  const asksForWork = Layer.succeed(
    Classifier,
    Classifier.of({
      turn: () =>
        Effect.succeed({
          complete: 1,
          namesAgent: 1,
          toSomeoneElse: 0,
          answersAgent: 0,
          onAgentTopic: 1,
          toAgent: 1,
          expectsResponse: 1,
          needsResearch: 1,
        }),
      overlap: () => Effect.succeed({ wantsStop: 0, toAgent: 0 }),
      about: () => Effect.succeed(0),
      ownSession: () => Effect.succeed(1),
    }),
  );

  it('tells a worker starting work which notes and earlier work the conversation has', async () => {
    const home = mkdtempSync(join(tmpdir(), 'chorus-'));
    mkdirSync(join(home, 'notes'));
    writeFileSync(join(home, 'notes/s.md'), 'The licence is MIT.');
    writeFileSync(join(home, 'notes/s-clone.md'), 'Cloned under /work/repos/app.');
    writeFileSync(join(home, 'notes/s.summary.md'), '# Summary of the licence question');
    writeFileSync(join(home, 'notes/sx.md'), 'Another conversation.');
    const worker: string[] = [];
    const model = Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: ({ prompt }) => {
          if (!JSON.stringify(prompt.content[0]).includes('background worker for')) {
            return Stream.fromIterable([finish('stop')]);
          }
          worker.push(JSON.stringify(prompt.content.at(-1)));
          return Stream.fromIterable(
            worker.length === 1
              ? call('w1', 'handoff', { sessionId: 's', summary: 'Done.', notePath: '/notes/s.md' })
              : [finish('stop')],
          );
        },
      }),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('s', {
          type: 'work',
          t: Date.now() - 60_000,
          id: 'old',
          state: 'started',
          ask: 'What licence is it under?',
        });
        yield* inbox.append('s', {
          type: 'work',
          t: Date.now() - 50_000,
          id: 'old',
          state: 'finished',
          text: 'It is MIT.',
          note: '/notes/s.md',
        });
        yield* inbox.append('s', say('Sam', 'Coral, check the licence of its dependencies'));
        yield* Effect.sleep('300 millis');
      }).pipe(Effect.provide(stack(model, home, [], 0, { classifier: asksForWork }))),
    );
    const first = worker[0]!;
    expect(first).toContain('needs work');
    expect(first).toContain('/notes/s.md');
    expect(first).toContain('/notes/s-clone.md');
    // Another conversation's note, and the summary as a note, are not listed.
    expect(first).not.toContain('/notes/sx.md');
    expect(first).toContain('What licence is it under?');
    expect(first).toContain('It is MIT.');
    // This worker has not worked here before, so it is given the summary.
    expect(first).toContain('Summary of the licence question');
  });

  it('tells a worker that repeats a command to stop, and the speaker when work ends unfinished', async () => {
    const home = mkdtempSync(join(tmpdir(), 'chorus-'));
    mkdirSync(join(home, 'notes'));
    const speaker: string[] = [];
    const worker: string[] = [];
    const model = Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: ({ prompt }) => {
          const last = JSON.stringify(prompt.content.at(-1));
          if (!JSON.stringify(prompt.content[0]).includes('background worker for')) {
            speaker.push(last);
            return Stream.fromIterable([finish('stop')]);
          }
          worker.push(last);
          // The same command three times, then nothing more: no handoff.
          return Stream.fromIterable(
            worker.length <= 3
              ? call(`w${worker.length}`, 'bash', { command: 'echo same' })
              : [finish('stop')],
          );
        },
      }),
    );
    const events = await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('s', say('Sam', 'Coral, port the whole app'));
        yield* Effect.sleep('600 millis');
        return yield* inbox.read('s');
      }).pipe(Effect.provide(stack(model, home, [], 0, { classifier: asksForWork }))),
    );
    expect(worker[2]).not.toContain('same command');
    expect(worker[3]).toContain('same command 3 times');
    const work = events.flatMap((e) => (e.type === 'work' ? [e] : []));
    expect(work.at(-1)).toMatchObject({
      state: 'finished',
      text: 'The worker ended without a report.',
    });
    expect(speaker.some((p) => p.includes('ended without handing off a result'))).toBe(true);
  });

  it('puts a named secret in one command, keeps its value from the model, and records the use', async () => {
    const home = mkdtempSync(join(tmpdir(), 'chorus-'));
    mkdirSync(join(home, 'notes'));
    const value = 'ghp_0123456789abcdefghijABCDEFGHIJ456789';
    const asked: Array<{ names: ReadonlyArray<string>; askerId: string | undefined }> = [];
    const secrets = Layer.succeed(Secrets, {
      list: () => [
        {
          name: 'GH_TOKEN',
          ownerId: 'Sam',
          owner: 'Sam',
          shared: false,
          createdAt: 0,
          updatedAt: 0,
          lastUsedAt: null,
          lastUsedIn: null,
        },
      ],
      take: (names, use): SecretsTaken => {
        asked.push({ names, askerId: use.askerId });
        return names.every((n) => n === 'GH_TOKEN')
          ? { env: { GH_TOKEN: value }, refused: [] }
          : { env: {}, refused: ['There is no secret named "NOPE".'] };
      },
      scrub: (text) => text.replaceAll(value, '[secret GH_TOKEN]'),
    });
    const speaker: string[] = [];
    const worker: string[] = [];
    const model = Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: ({ prompt }) => {
          const last = JSON.stringify(prompt.content.at(-1));
          if (!JSON.stringify(prompt.content[0]).includes('background worker for')) {
            speaker.push(last);
            return Stream.fromIterable([finish('stop')]);
          }
          worker.push(last);
          const step = [
            () =>
              call('w1', 'bash', {
                command: 'echo "token=$GH_TOKEN" | tee /notes/s.md',
                secrets: ['GH_TOKEN'],
              }),
            // Without the secret named, the variable is not there; the file it wrote is scrubbed.
            () => call('w2', 'bash', { command: 'echo "again=$GH_TOKEN"; cat /notes/s.md' }),
            () => call('w3', 'bash', { command: 'echo never', secrets: ['NOPE'] }),
            () =>
              call('w4', 'handoff', { sessionId: 's', summary: 'Done.', notePath: '/notes/s.md' }),
          ][worker.length - 1];
          return Stream.fromIterable(step ? step() : [finish('stop')]);
        },
      }),
    );
    const events = await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('s', say('Sam', 'Coral, open the pull request'));
        yield* Effect.sleep('600 millis');
        return yield* inbox.read('s');
      }).pipe(Effect.provide(stack(model, home, [], 0, { classifier: asksForWork, secrets }))),
    );
    expect(worker[0]).toContain('Secrets that exist, by name: GH_TOKEN');
    expect(worker[1]).toContain('token=[secret GH_TOKEN]');
    expect(worker[2]).toContain('again=\\n');
    expect(worker[2]).toContain('token=[secret GH_TOKEN]');
    expect(worker[3]).toContain('Not run. There is no secret named');
    expect(worker[3]).not.toContain('never');
    // Asked for on behalf of the person whose line started the work.
    expect(asked).toEqual([
      { names: ['GH_TOKEN'], askerId: 'Sam' },
      { names: ['NOPE'], askerId: 'Sam' },
    ]);
    expect(events.filter((e) => e.type === 'secret_used')).toMatchObject([
      { names: ['GH_TOKEN'], agent: 'worker' },
    ]);
    // The value reached no model and no event; the note the speaker is handed is scrubbed too.
    expect(JSON.stringify([worker, speaker, events])).not.toContain(value);
    expect(speaker.join('\n')).toContain('[secret GH_TOKEN]');
  });

  it('lets the speaker start work the classifier did not, and separate work beside a busy worker', async () => {
    const home = mkdtempSync(join(tmpdir(), 'chorus-'));
    mkdirSync(join(home, 'notes'));
    // Meant for the agent, and just under what starts a worker by itself.
    const noWork = Layer.succeed(
      Classifier,
      Classifier.of({
        turn: () =>
          Effect.succeed({
            complete: 1,
            namesAgent: 1,
            toSomeoneElse: 0,
            answersAgent: 0,
            onAgentTopic: 1,
            toAgent: 1,
            expectsResponse: 1,
            needsResearch: 0.7,
          }),
        overlap: () => Effect.succeed({ wantsStop: 0, toAgent: 0 }),
        about: () => Effect.succeed(0),
        ownSession: () => Effect.succeed(1),
      }),
    );
    let made = 0;
    const sessions = Layer.effect(
      SessionMaker,
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        return {
          create: ({ title }: { readonly title: string }) =>
            Effect.gen(function* () {
              const sessionId = `made-${++made}`;
              yield* inbox
                .append(sessionId, {
                  type: 'session_started',
                  t: Date.now(),
                  host: 'web',
                  roomId: title,
                })
                .pipe(Effect.orDie);
              return { sessionId, host: 'web', roomId: title };
            }),
          reopen: () => Effect.succeed(true),
        };
      }),
    );
    const speaker: string[] = [];
    const worker: string[] = [];
    const model = Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: ({ prompt }) => {
          const last = JSON.stringify(prompt.content.at(-1));
          if (!JSON.stringify(prompt.content[0]).includes('background worker for')) {
            speaker.push(last);
            if (last.includes('Go ahead') && last.includes('said:')) {
              return Stream.fromIterable(
                call(`s${speaker.length}`, 'start_work', {
                  sessionId: 's',
                  request: 'Build tasks part one in a new worktree',
                }),
              );
            }
            if (last.includes('in parallel') && last.includes('said:')) {
              return Stream.fromIterable(
                call(`s${speaker.length}`, 'start_work', {
                  sessionId: 's',
                  request: 'Start result shaping',
                  separate: true,
                }),
              );
            }
            return Stream.fromIterable([finish('stop')]);
          }
          worker.push(last);
          // The first worker stays busy; the second ends at once.
          return Stream.fromIterable(
            worker.length === 1 ? call('w1', 'bash', { command: 'sleep 0.8' }) : [finish('stop')],
          );
        },
      }),
    );
    const [here, there] = await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('s', say('Sam', 'Go ahead, Coral.'));
        yield* Effect.sleep('300 millis');
        yield* inbox.append('s', say('Sam', 'Coral, start result shaping in parallel.'));
        yield* Effect.sleep('1500 millis');
        return [yield* inbox.read('s'), yield* inbox.read('made-1')] as const;
      }).pipe(
        Effect.provide(
          stack(model, home, [], 0, {
            classifier: noWork,
            sessions,
            env: { AGENT_WORKERS: '2' },
          }),
        ),
      ),
    );
    // The speaker is told outright that nothing started, and that start_work did.
    expect(speaker[0]).toContain('No worker was started for this line');
    expect(speaker[0]).toContain('No worker is working for this conversation now');
    expect(speaker[1]).toContain('Started: a worker is on this now');
    expect(worker[0]).toContain('Build tasks part one in a new worktree');
    expect(worker[0]).toContain('Go ahead, Coral.');
    const started = (events: typeof here) =>
      events.flatMap((e) => (e.type === 'work' && e.state === 'started' ? [e] : []));
    expect(started(here)).toMatchObject([{ ask: 'Build tasks part one in a new worktree' }]);
    // Asked for beside the busy worker: a session and a worker of its own, not a line to the first.
    expect(speaker.some((p) => p.includes('No new work was started for this line'))).toBe(true);
    expect(speaker.some((p) => p.includes('Started: a worker of its own is on this'))).toBe(true);
    expect(here.filter((e) => e.type === 'session_opened')).toMatchObject([
      { sessionId: 'made-1' },
    ]);
    expect(started(there)).toMatchObject([{ ask: 'Start result shaping', by: 'Sam' }]);
    expect(
      new Set(
        started(here)
          .concat(started(there))
          .map((e) => e.worker),
      ).size,
    ).toBe(2);
    expect(worker.some((w) => w.includes('work in a checkout or worktree of your own'))).toBe(true);
    // The worker already at work here is told the request is taken, so it is not done twice.
    expect(worker.some((w) => w.includes('is being done by another worker at the same time'))).toBe(
      true,
    );
  });

  it("uses another person's accounts only when that person allowed them for the session", async () => {
    const home = mkdtempSync(join(tmpdir(), 'chorus-'));
    mkdirSync(join(home, 'notes'));
    const calls: Array<{ tool: string; accountId: string | undefined }> = [];
    const taken: Array<ReadonlyArray<string>> = [];
    const services = Layer.mergeAll(
      Layer.succeed(Integrations, {
        enabled: true,
        call: async (tool, _args, accountId) => {
          calls.push({ tool, accountId });
          return { ok: true, text: `done as ${accountId}` };
        },
      }),
      Layer.succeed(Secrets, {
        list: () => [],
        take: (_names, use): SecretsTaken => {
          taken.push([...(use.allowedIds ?? [])]);
          return { env: {}, refused: [] };
        },
        scrub: (text) => text,
      }),
    );
    const speaker: string[] = [];
    const worker: string[] = [];
    const create = { path: 'tools.github.pulls.create', input: '{}' };
    const model = Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: ({ prompt }) => {
          const last = JSON.stringify(prompt.content.at(-1));
          if (!JSON.stringify(prompt.content[0]).includes('background worker for')) {
            speaker.push(last);
            const step = [
              // Sam cannot allow Nick's accounts: Nick has said nothing here.
              () => call('s1', 'share_accounts', { sessionId: 's', person: 'Nick', allowed: true }),
            ][speaker.length - 1];
            // Later turns: Nick's own line came, so it is recorded.
            if (last.includes('use my account')) {
              return Stream.fromIterable(
                call(`s${speaker.length}`, 'share_accounts', {
                  sessionId: 's',
                  person: 'nick',
                  allowed: true,
                }),
              );
            }
            return Stream.fromIterable(step ? step() : [finish('stop')]);
          }
          worker.push(last);
          const step = [
            () => call('w1', 'executor_call', { ...create, as: 'Nick' }),
            () => call('w2', 'executor_call', create),
            () => call('w3', 'bash', { command: 'sleep 0.4' }),
            () => call('w4', 'executor_call', { ...create, as: 'nick' }),
            () => call('w5', 'bash', { command: 'true', secrets: ['NICK_TOKEN'] }),
            () =>
              call('w6', 'handoff', { sessionId: 's', summary: 'Done.', notePath: '/notes/s.md' }),
          ][worker.length - 1];
          return Stream.fromIterable(step ? step() : [finish('stop')]);
        },
      }),
    );
    const events = await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('s', say('Sam', "Coral, open the pull request under Nick's account"));
        yield* Effect.sleep('250 millis');
        yield* inbox.append('s', say('Nick', 'Coral, yes, use my account for it'));
        yield* Effect.sleep('1200 millis');
        return yield* inbox.read('s');
      }).pipe(
        Effect.provide(stack(model, home, [], 0, { classifier: asksForWork, secrets: services })),
      ),
    );
    // Named before Nick allowed it: refused, and the call was not made as anyone.
    expect(worker[1]).toContain('Nick has not allowed their accounts');
    expect(worker[1]).toContain('Calls can be made as: Sam');
    expect(speaker.join('\n')).toContain('Not recorded: Nick has said nothing here');
    // Nobody named: the person who asked. Named after Nick said so: Nick.
    expect(calls).toEqual([
      { tool: 'call', accountId: 'Sam' },
      { tool: 'call', accountId: 'Nick' },
    ]);
    expect(worker.join('\n')).toContain('Nick has allowed their accounts for work in this session');
    expect(taken).toEqual([['Nick']]);
    expect(events.filter((e) => e.type === 'accounts')).toMatchObject([
      { by: 'Nick', byId: 'Nick', allowed: true, how: 'said' },
    ]);
    expect(events.filter((e) => e.type === 'integration_used')).toMatchObject([
      { what: 'tools.github.pulls.create', by: 'Sam' },
      { what: 'tools.github.pulls.create', by: 'Nick' },
    ]);
  });

  it('gives a busy worker what is said, reports its progress, and shows its files', async () => {
    const home = mkdtempSync(join(tmpdir(), 'chorus-'));
    mkdirSync(join(home, 'notes'));
    mkdirSync(join(home, 'files'));
    writeFileSync(join(home, 'notes/shot.png'), 'png');
    const speaker: string[] = [];
    const worker: string[] = [];
    let round = 0;
    const model = Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: ({ prompt }) => {
          const last = JSON.stringify(prompt.content.at(-1));
          if (!JSON.stringify(prompt.content[0]).includes('background worker for')) {
            speaker.push(last);
            return Stream.fromIterable([finish('stop')]);
          }
          worker.push(last);
          const step = [
            () => call('w1', 'bash', { command: 'echo started' }),
            () => call('w2', 'progress', { sessionId: 's', text: 'The server is up.' }),
            () => call('w3', 'show', { sessionId: 's', paths: ['/notes/shot.png', '/etc/hosts'] }),
            () =>
              call('w4', 'show', { sessionId: 's', paths: ['/notes/shot.png'], caption: 'Before' }),
            () =>
              call('w5', 'handoff', { sessionId: 's', summary: 'Done.', notePath: '/notes/s.md' }),
          ][round++];
          // The first round takes a while, so the second line is said while the worker is busy.
          return Stream.fromEffect(Effect.sleep(round === 1 ? '150 millis' : '0 millis')).pipe(
            Stream.flatMap(() => Stream.fromIterable(step ? step() : [finish('stop')])),
          );
        },
      }),
    );
    const verdict = {
      complete: 1,
      namesAgent: 0,
      toSomeoneElse: 0,
      answersAgent: 0,
      onAgentTopic: 1,
    };
    const classifier = Layer.succeed(
      Classifier,
      Classifier.of({
        turn: ({ transcript }) =>
          Effect.succeed(
            transcript.at(-1)!.text.includes('auth')
              ? // Said to the agent, asking for nothing: a detail for the work under way.
                { ...verdict, toAgent: 0.97, expectsResponse: 0.1, needsResearch: 0.5 }
              : { ...verdict, toAgent: 1, namesAgent: 1, expectsResponse: 1, needsResearch: 1 },
          ),
        overlap: () => Effect.succeed({ wantsStop: 0, toAgent: 0 }),
        about: () => Effect.succeed(0),
        ownSession: () => Effect.succeed(1),
      }),
    );
    const events = await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('s', say('Sam', 'Coral, run the app and show me'));
        yield* Effect.sleep('60 millis');
        yield* inbox.append('s', say('Sam', 'I usually turn auth off first'));
        yield* Effect.sleep('500 millis');
        return yield* inbox.read('s');
      }).pipe(Effect.provide(stack(model, home, [], 0, { classifier }))),
    );
    // One task: the second line reached the worker inside it, with the result of its command.
    expect(worker.filter((w) => w.includes('needs work'))).toHaveLength(1);
    expect(worker[1]).toContain('Said in the conversation while you were working');
    expect(worker[1]).toContain('I usually turn auth off first');
    // That it reached the worker is marked on the work's row, not said aloud; the progress
    // report is said, and is on the row too.
    const work = events.flatMap((e) => (e.type === 'work' ? [e] : []));
    expect(work.map((e) => e.state)).toEqual(
      expect.arrayContaining(['started', 'told', 'progress']),
    );
    expect(work[0]).toMatchObject({ state: 'started', by: 'Sam', worker: 'worker' });
    expect(new Set(work.map((e) => e.id)).size).toBe(1);
    expect(speaker.some((p) => p.includes('passed it on'))).toBe(false);
    const report = speaker.find((p) => p.includes('reports on work under way'))!;
    expect(report).toContain('The server is up.');
    // While the worker is busy, the speaker's turn says what it is working on.
    expect(speaker.some((p) => p.includes('has been working here for'))).toBe(true);
    // Only files in the workspace are shown, and they land in the conversation.
    expect(worker[3]).toContain('Nothing was shown');
    expect(events.filter((e) => e.type === 'shown')).toMatchObject([
      { paths: ['notes/shot.png'], caption: 'Before' },
    ]);
  });

  it('keeps a standing summary of a long conversation and gives it to a speaker that takes it up', async () => {
    const home = mkdtempSync(join(tmpdir(), 'chorus-'));
    mkdirSync(join(home, 'notes'));
    mkdirSync(join(home, 'files'));
    const speaker: string[] = [];
    const worker: string[] = [];
    let n = 0;
    const model = Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: ({ prompt }) => {
          const last = JSON.stringify(prompt.content.at(-1));
          if (JSON.stringify(prompt.content[0]).includes('background worker for')) {
            worker.push(last);
            return Stream.fromIterable(
              last.includes('Upkeep')
                ? call(`u${++n}`, 'bash', {
                    command:
                      'echo "# Summary of the launch: it is on Friday" > /notes/s.summary.md',
                  })
                : [finish('stop')],
            );
          }
          speaker.push(last);
          const id = /Conversation (\w+) \(/.exec(last)?.[1];
          return Stream.fromIterable(
            id && last.includes('said:')
              ? call(`r${++n}`, 'respond', { sessionId: id, text: 'Noted.' })
              : [finish('stop')],
          );
        },
      }),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('s', say('Sam', 'Coral, the launch is on Friday'));
        yield* Effect.sleep('200 millis');
        // The session ends, and its only speaker is given another conversation.
        yield* inbox.append('s', { type: 'session_ended', t: Date.now(), reason: 'left' });
        yield* Effect.sleep('100 millis');
        yield* inbox.append('t', say('Ada', 'Coral, are you there'));
        yield* Effect.sleep('200 millis');
        yield* inbox.append('t', { type: 'session_ended', t: Date.now(), reason: 'left' });
        // The first conversation is opened again, hours later as far as the speaker knows.
        yield* inbox.append('s', say('Sam', 'Coral, when was it again'));
        yield* Effect.sleep('250 millis');
      }).pipe(
        Effect.provide(
          stack(model, home, [], 0, {
            env: { AGENT_SPEAKERS: '1', AGENT_SUMMARY_EVERY: '2' },
          }),
        ),
      ),
    );
    // Two lines were spoken in `s` (Sam's and the reply): a worker was asked to summarize it.
    const upkeep = worker.find((w) => w.includes('Upkeep'))!;
    expect(upkeep).toContain('standing summary of conversation s');
    expect(upkeep).toContain('/notes/s.summary.md');
    // How far the summary reaches is kept for the next start.
    expect(JSON.parse(readFileSync(join(home, 'settings/summaries.json'), 'utf8'))).toMatchObject({
      s: expect.any(Number),
    });
    // The speaker had `t` in between. Back in `s`, it is given the summary and the latest lines.
    const back = speaker.find((p) => p.includes('when was it again'))!;
    expect(back).toContain('taking up this conversation');
    expect(back).toContain('it is on Friday');
    expect(back).toContain('The standing summary of this conversation');
    // In `t` there was nothing earlier to be told about.
    const fresh = speaker.find((p) => p.includes('are you there'))!;
    expect(fresh).not.toContain('taking up this conversation');
  });

  it('answers two conversations at once, each with its own speaker', async () => {
    const started: number[] = [];
    const done: number[] = [];
    const model = Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: () => {
          started.push(Date.now());
          return Stream.fromEffect(Effect.sleep('200 millis')).pipe(
            Stream.flatMap(() => {
              done.push(Date.now());
              return Stream.fromIterable([finish('stop')]);
            }),
          );
        },
      }),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('a', say('Sam', 'Coral, are you there'));
        yield* inbox.append('b', say('Ada', 'Coral, hello'));
        yield* Effect.sleep('500 millis');
      }).pipe(Effect.provide(stack(model, mkdtempSync(join(tmpdir(), 'chorus-')), []))),
    );
    expect(started).toHaveLength(2);
    // The second turn started before the first finished.
    expect(Math.max(...started)).toBeLessThan(Math.min(...done));
  });

  it('works for two conversations at once, each with its own worker', async () => {
    const started: Array<{ id: string; at: number }> = [];
    const done: number[] = [];
    const model = Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: ({ prompt }) => {
          const last = JSON.stringify(prompt.content.at(-1));
          const id = /Conversation (\w+) \(.*needs work/.exec(last)?.[1];
          if (!id) return Stream.fromIterable([finish('stop')]);
          started.push({ id, at: Date.now() });
          return Stream.fromEffect(Effect.sleep('200 millis')).pipe(
            Stream.flatMap(() => {
              done.push(Date.now());
              return Stream.fromIterable(
                call(`h-${id}`, 'handoff', {
                  sessionId: id,
                  summary: 'Ok.',
                  notePath: '/notes/x.md',
                }),
              );
            }),
          );
        },
      }),
    );
    const classifier = Layer.succeed(
      Classifier,
      Classifier.of({
        turn: () =>
          Effect.succeed({
            complete: 1,
            namesAgent: 1,
            toAgent: 1,
            toSomeoneElse: 0,
            expectsResponse: 1,
            answersAgent: 0,
            onAgentTopic: 0,
            needsResearch: 1,
          }),
        overlap: () => Effect.succeed({ wantsStop: 0, toAgent: 0 }),
        about: () => Effect.succeed(0),
        ownSession: () => Effect.succeed(1),
      }),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('a', say('Sam', 'Coral, build the first one'));
        yield* inbox.append('b', say('Ada', 'Coral, build the second one'));
        yield* Effect.sleep('500 millis');
      }).pipe(
        Effect.provide(stack(model, mkdtempSync(join(tmpdir(), 'chorus-')), [], 0, { classifier })),
      ),
    );
    expect(started.map((s) => s.id).sort()).toEqual(['a', 'b']);
    // The second started before the first finished.
    expect(Math.max(...started.map((s) => s.at))).toBeLessThan(Math.min(...done));
  });

  it('gives a main-room lookup that runs many commands a session of its own, and finishes it there', async () => {
    const worker: string[] = [];
    const spoken: string[] = [];
    const model = Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: ({ prompt }) => {
          const last = JSON.stringify(prompt.content.at(-1));
          if (!JSON.stringify(prompt.content[0]).includes('background worker for')) {
            spoken.push(last);
            return Stream.fromIterable([finish('stop')]);
          }
          worker.push(last);
          // Three commands, one more than a lookup is allowed here, then a handoff that still
          // names the main room.
          return Stream.fromIterable(
            worker.length <= 3
              ? call(`w${worker.length}`, 'bash', { command: `echo step ${worker.length}` })
              : worker.length === 4
                ? call('h1', 'handoff', {
                    sessionId: 'main',
                    summary: 'Done.',
                    notePath: '/notes/x.md',
                  })
                : [finish('stop')],
          );
        },
      }),
    );
    const classifier = Layer.succeed(
      Classifier,
      Classifier.of({
        turn: () =>
          Effect.succeed({
            complete: 1,
            namesAgent: 1,
            toAgent: 1,
            toSomeoneElse: 0,
            expectsResponse: 1,
            answersAgent: 0,
            onAgentTopic: 0,
            needsResearch: 1,
          }),
        overlap: () => Effect.succeed({ wantsStop: 0, toAgent: 0 }),
        about: () => Effect.succeed(0),
        ownSession: () => Effect.succeed(0.1),
      }),
    );
    let made = 0;
    const sessions = Layer.effect(
      SessionMaker,
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        return {
          create: ({ title }: { readonly title: string }) =>
            Effect.gen(function* () {
              const sessionId = `made-${++made}`;
              yield* inbox
                .append(sessionId, {
                  type: 'session_started',
                  t: Date.now(),
                  host: 'web',
                  roomId: title,
                })
                .pipe(Effect.orDie);
              return { sessionId, host: 'web', roomId: title };
            }),
          reopen: () => Effect.succeed(true),
        };
      }),
    );
    const [main, moved] = await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('main', say('Sam', 'Coral, what is slow in the build?'));
        yield* Effect.sleep('900 millis');
        return [yield* inbox.read('main'), yield* inbox.read('made-1')];
      }).pipe(
        Effect.provide(
          stack(model, mkdtempSync(join(tmpdir(), 'chorus-')), [], 0, {
            classifier,
            sessions,
            env: { AGENT_LOOKUP_MAX_COMMANDS: '2' },
          }),
        ),
      ),
    );
    // It began as a lookup in the main room and was moved once it passed two commands.
    expect(main!.flatMap((e) => (e.type === 'routed' ? [[e.to, e.why]] : []))).toEqual([
      ['main', 'lookup'],
      ['made-1', 'promoted'],
    ]);
    expect(main!.flatMap((e) => (e.type === 'session_opened' ? [e.sessionId] : []))).toEqual([
      'made-1',
    ]);
    // Its row in the main room ends by saying where it went.
    const row = main!.flatMap((e) => (e.type === 'work' ? [e] : []));
    expect(row.map((e) => e.state)).toEqual(['started', 'finished']);
    expect(row[1]!.text).toContain('a session of its own');
    // The session has what was asked, and the same piece of work from there to its result,
    // although the worker's handoff still named the main room.
    expect(moved!.filter((e) => e.type === 'utterance')).toMatchObject([
      { text: 'Coral, what is slow in the build?', copiedFrom: 'main' },
    ]);
    const there = moved!.flatMap((e) => (e.type === 'work' ? [e] : []));
    expect(there.map((e) => e.state)).toEqual(['started', 'finished']);
    expect(there.map((e) => e.id)).toEqual([row[0]!.id, row[0]!.id]);
    expect(there[1]!.text).toBe('Done.');
    // The worker is told where its work is now, and the asker hears the result where they asked.
    expect(worker.some((p) => p.includes('conversation made-1'))).toBe(true);
    expect(spoken.some((p) => p.includes('has finished in its session'))).toBe(true);
  });

  it('moves a lookup running in the main room into its own session when a person asks the speaker to', async () => {
    const spoken: string[] = [];
    let asked = false;
    const model = Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: ({ prompt }) => {
          const last = JSON.stringify(prompt.content.at(-1));
          if (JSON.stringify(prompt.content[0]).includes('background worker for')) {
            // A lookup that is still running when the person asks for it to be moved.
            return Stream.fromEffect(Effect.sleep('500 millis')).pipe(
              Stream.flatMap(() =>
                Stream.fromIterable(
                  last.includes('needs work')
                    ? call('h1', 'handoff', {
                        sessionId: 'main',
                        summary: 'Done.',
                        notePath: '/notes/x.md',
                      })
                    : [finish('stop')],
                ),
              ),
            );
          }
          spoken.push(last);
          if (last.includes('do that in its own session') && !asked) {
            asked = true;
            return Stream.fromIterable(call('o1', 'own_session', {}));
          }
          return Stream.fromIterable([finish('stop')]);
        },
      }),
    );
    const classifier = Layer.succeed(
      Classifier,
      Classifier.of({
        turn: ({ transcript }) =>
          Effect.succeed({
            complete: 1,
            namesAgent: 1,
            toAgent: 1,
            toSomeoneElse: 0,
            expectsResponse: 1,
            answersAgent: 0,
            onAgentTopic: 0,
            // The request to move it is not itself work for a worker.
            needsResearch: transcript.at(-1)!.text.includes('own session') ? 0 : 1,
          }),
        overlap: () => Effect.succeed({ wantsStop: 0, toAgent: 0 }),
        about: () => Effect.succeed(0),
        ownSession: () => Effect.succeed(0.1),
      }),
    );
    let made = 0;
    const sessions = Layer.effect(
      SessionMaker,
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        return {
          create: ({ title }: { readonly title: string }) =>
            Effect.gen(function* () {
              const sessionId = `made-${++made}`;
              yield* inbox
                .append(sessionId, {
                  type: 'session_started',
                  t: Date.now(),
                  host: 'web',
                  roomId: title,
                })
                .pipe(Effect.orDie);
              return { sessionId, host: 'web', roomId: title };
            }),
          reopen: () => Effect.succeed(true),
        };
      }),
    );
    const [main, moved] = await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('main', say('Sam', 'Coral, what is slow in the build?'));
        yield* Effect.sleep('150 millis');
        yield* inbox.append('main', say('Sam', 'Coral, do that in its own session'));
        yield* Effect.sleep('1200 millis');
        return [yield* inbox.read('main'), yield* inbox.read('made-1')];
      }).pipe(
        Effect.provide(
          stack(model, mkdtempSync(join(tmpdir(), 'chorus-')), [], 0, { classifier, sessions }),
        ),
      ),
    );
    expect(main!.flatMap((e) => (e.type === 'routed' ? [[e.to, e.why]] : []))).toEqual([
      ['main', 'lookup'],
      ['made-1', 'promoted'],
    ]);
    const row = main!.flatMap((e) => (e.type === 'work' ? [e] : []));
    expect(row.at(-1)!.text).toContain('Moved, as asked');
    // The speaker is told what was moved, and the work finishes in the session.
    expect(spoken.some((p) => p.includes('now continues in the session'))).toBe(true);
    expect(
      moved!.flatMap((e) => (e.type === 'work' && e.state === 'finished' ? [e.text] : [])),
    ).toEqual(['Done.']);
  });

  it('does longer work asked for in the main room in a session of its own, reuses it, and does quick lookups in the main room', async () => {
    const worked: string[] = [];
    const spoken: string[] = [];
    const model = Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: ({ prompt }) => {
          const last = JSON.stringify(prompt.content.at(-1));
          const id = /Conversation ([\w-]+) \(.*needs work/.exec(last)?.[1];
          if (!id) {
            spoken.push(last);
            return Stream.fromIterable([finish('stop')]);
          }
          worked.push(id);
          return Stream.fromIterable(
            call(`h-${worked.length}`, 'handoff', {
              sessionId: id,
              summary: 'Done.',
              notePath: '/notes/x.md',
            }),
          );
        },
      }),
    );
    const classifier = Layer.succeed(
      Classifier,
      Classifier.of({
        turn: () =>
          Effect.succeed({
            complete: 1,
            namesAgent: 1,
            toAgent: 1,
            toSomeoneElse: 0,
            expectsResponse: 1,
            answersAgent: 0,
            onAgentTopic: 0,
            needsResearch: 1,
          }),
        overlap: () => Effect.succeed({ wantsStop: 0, toAgent: 0 }),
        // One line reads like the work of sessions that have finished.
        about: ({ transcript }) =>
          Effect.succeed(transcript.at(-1)!.text.includes('follow-up') ? 0.95 : 0),
        // Questions are quick lookups; everything else is longer work.
        ownSession: ({ transcript }) =>
          Effect.succeed(/^Coral, what/.test(transcript.at(-1)!.text) ? 0.1 : 0.9),
      }),
    );
    let made = 0;
    // A host that can open sessions: it records the start, as the web host does.
    const sessions = Layer.effect(
      SessionMaker,
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        return {
          create: ({ title }: { readonly title: string }) =>
            Effect.gen(function* () {
              const sessionId = `made-${++made}`;
              yield* inbox
                .append(sessionId, {
                  type: 'session_started',
                  t: Date.now(),
                  host: 'web',
                  roomId: title,
                })
                .pipe(Effect.orDie);
              return { sessionId, host: 'web', roomId: title };
            }),
          reopen: () => Effect.succeed(true),
        };
      }),
    );
    const [main, first, second] = await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append(
          'main',
          say('Sam', 'Coral, please review pull request 14690 in phoenix'),
        );
        yield* Effect.sleep('300 millis');
        // The same pull request: the same session. Another one: a new session.
        yield* inbox.append('main', say('Sam', 'Coral, rebase PR 14690 onto main'));
        yield* Effect.sleep('300 millis');
        yield* inbox.append('main', say('Sam', 'Coral, look at issue 77 as well'));
        yield* Effect.sleep('300 millis');
        // A quick lookup is done in the main room, and no session is opened for it.
        yield* inbox.append('main', say('Sam', 'Coral, what issues are open in phoenix?'));
        yield* Effect.sleep('300 millis');
        // A lookup about the work of a session is done in that session.
        yield* inbox.append('main', say('Sam', 'Coral, what does CI say on PR 14690?'));
        yield* Effect.sleep('300 millis');
        // Two lookups asked at the same moment are two pieces of work.
        yield* inbox.append('main', say('Sam', 'Coral, what version of node is pinned?'));
        yield* inbox.append('main', say('Riley', 'Coral, what is the latest tag?'));
        yield* Effect.sleep('400 millis');
        // Being like finished work does not reuse its session: only naming it does.
        yield* inbox.append('main', say('Sam', 'Coral, do the follow-up tidy now'));
        yield* Effect.sleep('300 millis');
        return [
          yield* inbox.read('main'),
          yield* inbox.read('made-1'),
          yield* inbox.read('made-2'),
        ];
      }).pipe(
        Effect.provide(
          stack(model, mkdtempSync(join(tmpdir(), 'chorus-')), [], 0, { classifier, sessions }),
        ),
      ),
    );
    expect(worked).toEqual([
      'made-1',
      'made-1',
      'made-2',
      'main',
      'made-1',
      'main',
      'main',
      'made-3',
    ]);
    // Where each request went, and why, is written into the main room.
    expect(main!.flatMap((e) => (e.type === 'routed' ? [[e.to, e.why]] : []))).toEqual([
      ['made-1', 'new'],
      ['made-1', 'reference'],
      ['made-2', 'new'],
      ['main', 'lookup'],
      ['made-1', 'reference'],
      ['main', 'lookup'],
      ['main', 'lookup'],
      ['made-3', 'new'],
    ]);
    // The main room gets a card for each session opened, and none of the work's own lines.
    expect(main!.flatMap((e) => (e.type === 'session_opened' ? [e.title] : []))).toEqual([
      'Review pull request 14690 in phoenix',
      'Look at issue 77 as well',
      'Do the follow-up tidy now',
    ]);
    // Each lookup has a row of its own in the main room, started and finished.
    const rows = main!.flatMap((e) => (e.type === 'work' ? [e] : []));
    expect(rows.flatMap((e) => (e.state === 'started' ? [e.ask] : []))).toEqual([
      'Coral, what issues are open in phoenix?',
      'Coral, what version of node is pinned?',
      'Coral, what is the latest tag?',
    ]);
    expect(new Set(rows.map((e) => e.id)).size).toBe(3);
    expect(rows.filter((e) => e.state === 'finished')).toHaveLength(3);
    expect(main!.some((e) => e.type === 'shown')).toBe(false);
    // The session has a copy of what was asked, and the work's row from start to finish.
    expect(first!.filter((e) => e.type === 'utterance')).toMatchObject([
      { text: 'Coral, please review pull request 14690 in phoenix', copiedFrom: 'main' },
      { text: 'Coral, rebase PR 14690 onto main', copiedFrom: 'main' },
      { text: 'Coral, what does CI say on PR 14690?', copiedFrom: 'main' },
    ]);
    expect(first!.flatMap((e) => (e.type === 'work' ? [e.state] : []))).toEqual(
      expect.arrayContaining(['started', 'finished']),
    );
    expect(second!.filter((e) => e.type === 'utterance')).toHaveLength(1);
    // The main room's speaker is told where the work is being done, and what is open.
    expect(spoken.some((p) => p.includes('a session opened for it'))).toBe(true);
    expect(spoken.some((p) => p.includes('This is the main room'))).toBe(true);
    // The person who asked is still in the main room: its speaker is given the result to say.
    expect(spoken.some((p) => p.includes('has finished in its session'))).toBe(true);
  });

  it('names a session it opens with a title a model wrote, at once or when the title comes late', async () => {
    const run = async (titleAfterMs: number) => {
      const model = Layer.effect(
        LanguageModel.LanguageModel,
        LanguageModel.make({
          generateText: () => Effect.succeed([]),
          streamText: ({ prompt }) => {
            const last = JSON.stringify(prompt.content.at(-1));
            if (JSON.stringify(prompt.content[0]).includes('You name pieces of software work')) {
              return Stream.unwrap(
                Effect.sleep(`${titleAfterMs} millis`).pipe(
                  Effect.as(
                    Stream.fromIterable<Response.StreamPartEncoded>([
                      { type: 'text-start', id: 't' },
                      {
                        type: 'text-delta',
                        id: 't',
                        delta: '"Review phoenix pull request 14690."\n',
                      },
                      { type: 'text-end', id: 't' },
                      finish('stop'),
                    ]),
                  ),
                ),
              );
            }
            const id = /Conversation ([\w-]+) \(.*needs work/.exec(last)?.[1];
            return Stream.fromIterable(
              id
                ? call('h', 'handoff', { sessionId: id, summary: 'Done.', notePath: '/notes/x.md' })
                : [finish('stop')],
            );
          },
        }),
      );
      const classifier = Layer.succeed(
        Classifier,
        Classifier.of({
          turn: () =>
            Effect.succeed({
              complete: 1,
              namesAgent: 1,
              toAgent: 1,
              toSomeoneElse: 0,
              expectsResponse: 1,
              answersAgent: 0,
              onAgentTopic: 0,
              needsResearch: 1,
            }),
          overlap: () => Effect.succeed({ wantsStop: 0, toAgent: 0 }),
          about: () => Effect.succeed(0),
          ownSession: () => Effect.succeed(1),
        }),
      );
      const sessions = Layer.effect(
        SessionMaker,
        Effect.gen(function* () {
          const inbox = yield* Inbox;
          return {
            create: ({ title }: { readonly title: string }) =>
              inbox
                .append('made', {
                  type: 'session_started',
                  t: Date.now(),
                  host: 'web',
                  roomId: title,
                })
                .pipe(Effect.orDie, Effect.as({ sessionId: 'made', host: 'web', roomId: title })),
            reopen: () => Effect.succeed(true),
          };
        }),
      );
      return Effect.runPromise(
        Effect.gen(function* () {
          const inbox = yield* Inbox;
          yield* Effect.sleep('20 millis');
          yield* inbox.append(
            'main',
            say('Sam', 'Coral, so um could you please look at that PR 14690'),
          );
          yield* Effect.sleep('500 millis');
          return [yield* inbox.read('main'), yield* inbox.read('made')];
        }).pipe(
          Effect.provide(
            stack(model, mkdtempSync(join(tmpdir(), 'chorus-')), [], 0, {
              classifier,
              sessions,
              env: { AGENT_SESSION_TITLES: 'true', AGENT_TITLE_WAIT_MS: '150' },
            }),
          ),
        ),
      );
    };
    // In time: the session is opened under the written title, without quotes or a full stop.
    const [main, made] = await run(0);
    expect(main!.flatMap((e) => (e.type === 'session_opened' ? [e.title] : []))).toEqual([
      'Review phoenix pull request 14690',
    ]);
    expect(made!.some((e) => e.type === 'session_titled')).toBe(false);
    // Late: it opens under the request itself, and is given the written title when it comes.
    const [mainLate, madeLate] = await run(300);
    expect(mainLate!.flatMap((e) => (e.type === 'session_opened' ? [e.title] : []))).toEqual([
      'So um could you please look at that PR 14690',
    ]);
    expect(madeLate!.flatMap((e) => (e.type === 'session_titled' ? [e.title] : []))).toEqual([
      'Review phoenix pull request 14690',
    ]);
  });

  it('offers a move once the talk in a session has left its subject, and not for one aside', async () => {
    const model = Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: () => Stream.fromIterable([finish('stop')]),
      }),
    );
    // People talking to each other: nothing is for the agent. Lines about lunch are off the
    // session's subject; lines about the login page are on it.
    const classifier = Layer.succeed(
      Classifier,
      Classifier.of({
        turn: () =>
          Effect.succeed({
            complete: 1,
            namesAgent: 0,
            toAgent: 0,
            toSomeoneElse: 1,
            expectsResponse: 0,
            answersAgent: 0,
            onAgentTopic: 0,
            needsResearch: 0,
          }),
        overlap: () => Effect.succeed({ wantsStop: 0, toAgent: 0 }),
        about: ({ transcript }) =>
          Effect.succeed(transcript.at(-1)!.text.includes('lunch') ? 0.05 : 0.95),
        ownSession: () => Effect.succeed(1),
      }),
    );
    const events = await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('s', {
          type: 'session_started',
          t: 1,
          host: 'web',
          roomId: 'Login page',
        });
        yield* inbox.append('s', { type: 'repo', t: 2, repo: 'acme/site' });
        const line = (t: number, text: string) =>
          inbox
            .append('s', { ...say('Sam', text), t })
            .pipe(Effect.andThen(Effect.sleep('15 millis')));
        // One aside, then back on the subject: the count starts again.
        yield* line(1000, 'what is for lunch');
        yield* line(2000, 'the login page redirect is wrong');
        yield* line(3000, 'lunch at noon?');
        yield* line(4000, 'lunch could be tacos');
        yield* line(5000, 'or lunch at the new place');
        yield* line(6000, 'lunch it is then');
        yield* Effect.sleep('80 millis');
        return yield* inbox.read('s');
      }).pipe(
        Effect.provide(
          stack(model, mkdtempSync(join(tmpdir(), 'chorus-')), [], 0, {
            classifier,
            env: { AGENT_DRIFT_LINES: '3', AGENT_DRIFT_MS: '1500' },
          }),
        ),
      ),
    );
    const prompts = events.flatMap((e) => (e.type === 'move_prompt' ? [e] : []));
    // One offer, for a new session, covering the talk since the last on-topic line.
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ to: null, since: 3000 });
  });

  it('has a page made by the page writer, writes it under the session, and opens it for the asker', async () => {
    const home = mkdtempSync(join(tmpdir(), 'chorus-'));
    mkdirSync(join(home, 'notes'));
    const asked: string[] = [];
    let spoke = 0;
    // One model for every agent: the page writer is told apart by what it is asked.
    const model = Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: ({ prompt }) => {
          const last = JSON.stringify(prompt.content.at(-1));
          if (last.includes('Make a page called')) {
            asked.push(last);
            return Stream.fromIterable([
              { type: 'text-start', id: 't' },
              {
                type: 'text-delta',
                id: 't',
                delta:
                  'Here it is:\n```html\n<!doctype html><html><head><link rel="stylesheet" href="chorus-page.css"></head><body><main><h1>Pulls</h1></main></body></html>\n```',
              },
              { type: 'text-end', id: 't' },
              finish('stop'),
            ] as Response.StreamPartEncoded[]);
          }
          if (last.includes('show me the pull requests') && spoke++ === 0) {
            return Stream.fromIterable(
              call('p1', 'page', {
                sessionId: 's',
                name: 'Open Pulls',
                description: 'A table of the open pull requests',
                content: '#1 Fix login (open)\n#2 Add cache (draft)',
              }),
            );
          }
          return Stream.fromIterable([finish('stop')]);
        },
      }),
    );
    const events = await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('s', {
          ...say('Sam', 'Coral, show me the pull requests'),
          speakerId: 'sam-id',
        });
        yield* Effect.sleep('400 millis');
        return yield* inbox.read('s');
      }).pipe(Effect.provide(stack(model, home, []))),
    );
    // The writer was given the facts; what it wrote is a file, without the fence around it.
    expect(asked[0]).toContain('#2 Add cache (draft)');
    const written = readFileSync(join(home, 'notes/s-pages/open-pulls.html'), 'utf8');
    expect(written.startsWith('<!doctype html>')).toBe(true);
    expect(written.endsWith('</html>')).toBe(true);
    expect(events.filter((e) => e.type === 'shown')).toMatchObject([
      { paths: ['notes/s-pages/open-pulls.html'], openFor: 'sam-id' },
    ]);
  });

  it('titles a session from the request and reads what a line refers to', () => {
    expect(titleFor('Coral', 'Hey Coral, can you please fix the login redirect?')).toBe(
      'Fix the login redirect',
    );
    expect(refsOf('see https://github.com/Arize-ai/phoenix/pull/18194 and issue 12')).toEqual({
      repo: 'Arize-ai/phoenix',
      refs: new Set(['#18194', '#12']),
    });
  });

  it('gives the speaker the note with a handoff, but only a note', async () => {
    const home = mkdtempSync(join(tmpdir(), 'chorus-'));
    mkdirSync(join(home, 'notes'));
    mkdirSync(join(home, 'files'));
    writeFileSync(join(home, 'notes/s.md'), 'Full result: the build takes 42 seconds.');
    writeFileSync(join(home, 'files/.env'), 'TOKEN=secret');
    const handoffs: string[] = [];
    // The worker hands off a note for conversation `s` and a file that is not a note for `x`.
    const model = Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: ({ prompt }) => {
          const last = JSON.stringify(prompt.content.at(-1));
          if (last.includes('background worker finished')) handoffs.push(last);
          const work = /Conversation (\w+) \(.*needs work/.exec(last)?.[1];
          return Stream.fromIterable(
            work
              ? call(`h-${work}`, 'handoff', {
                  sessionId: work,
                  summary: 'It is ready.',
                  notePath: work === 's' ? '/notes/s.md' : '/files/.env',
                })
              : [finish('stop')],
          );
        },
      }),
    );
    const researches = Layer.succeed(
      Classifier,
      Classifier.of({
        turn: () =>
          Effect.succeed({
            complete: 1,
            namesAgent: 1,
            toAgent: 1,
            toSomeoneElse: 0,
            expectsResponse: 1,
            answersAgent: 0,
            onAgentTopic: 0,
            needsResearch: 1,
          }),
        overlap: () => Effect.succeed({ wantsStop: 0, toAgent: 0 }),
        about: () => Effect.succeed(0),
        ownSession: () => Effect.succeed(1),
      }),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('s', say('Sam', 'Coral, how long does the build take'));
        yield* inbox.append('x', say('Ada', 'Coral, what is in the environment'));
        yield* Effect.sleep('400 millis');
      }).pipe(Effect.provide(stack(model, home, [], 0, { classifier: researches }))),
    );
    const about = (id: string) => handoffs.find((h) => h.includes(`conversation ${id}:`))!;
    expect(about('s')).toContain('the build takes 42 seconds');
    expect(about('x')).toContain('It is ready.');
    expect(handoffs.join('\n')).not.toContain('secret');
  });

  it('keeps the worker going until it hands off, and holds the result until someone is in the room', async () => {
    const home = mkdtempSync(join(tmpdir(), 'chorus-'));
    mkdirSync(join(home, 'notes'));
    writeFileSync(join(home, 'notes/s.md'), 'The build takes 42 seconds.');
    const prompts: string[] = [];
    // The worker's first round ends with no handoff. Its second, slower one hands off.
    const model = Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.succeed([]),
        streamText: ({ prompt }) => {
          const last = JSON.stringify(prompt.content.at(-1));
          prompts.push(last);
          if (!last.includes('That round ended without a handoff')) {
            return Stream.fromIterable([finish('stop')]);
          }
          return Stream.unwrap(
            Effect.delay(
              Effect.succeed(
                Stream.fromIterable(
                  call('h', 'handoff', {
                    sessionId: 's',
                    summary: 'It is ready.',
                    notePath: '/notes/s.md',
                  }),
                ),
              ),
              '80 millis',
            ),
          );
        },
      }),
    );
    const researches = Layer.succeed(
      Classifier,
      Classifier.of({
        turn: () =>
          Effect.succeed({
            complete: 1,
            namesAgent: 1,
            toAgent: 1,
            toSomeoneElse: 0,
            expectsResponse: 1,
            answersAgent: 0,
            onAgentTopic: 0,
            needsResearch: 1,
          }),
        overlap: () => Effect.succeed({ wantsStop: 0, toAgent: 0 }),
        about: () => Effect.succeed(0),
        ownSession: () => Effect.succeed(1),
      }),
    );
    const told = () => prompts.filter((p) => p.includes('background worker finished'));
    await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('s', say('Sam', 'Coral, how long does the build take'));
        yield* Effect.sleep('30 millis');
        yield* inbox.append('s', {
          type: 'participant_left',
          t: Date.now(),
          participantId: 'Sam',
          name: 'Sam',
        });
        yield* inbox.append('s', { type: 'session_ended', t: Date.now(), reason: 'left' });
        yield* Effect.sleep('300 millis');
        // The second round repeated the task, and its result waits: the room is empty.
        expect(prompts.find((p) => p.includes('That round ended'))).toContain('how long does');
        expect(told()).toEqual([]);
        yield* inbox.append('s', {
          type: 'participant_joined',
          t: Date.now(),
          participantId: 'Sam',
          name: 'Sam',
        });
        yield* Effect.sleep('200 millis');
      }).pipe(Effect.provide(stack(model, home, [], 0, { classifier: researches }))),
    );
    expect(told()).toHaveLength(1);
    expect(told()[0]).toContain('nobody was in the room');
    expect(told()[0]).toContain('42 seconds');
  });
  it("runs a turn through Codex on a ChatGPT plan, with the agent's own tools and prompt", async () => {
    const heard: string[] = [];
    const opened: CodexSessionOptions[] = [];
    const results: string[] = [];
    const plan = Layer.succeed(
      AgentModels,
      AgentModels.of({
        engine: (role) =>
          Effect.succeed({
            kind: 'codex',
            key: role,
            label: 'chatgpt/test',
            model: 'test',
            webSearch: true,
            home: '/nowhere',
          }),
        settings: () => {
          const choice = { provider: 'chatgpt', model: 'test', webSearch: true } as const;
          return { speaker: choice, worker: choice, pages: choice };
        },
        catalog: Effect.die('unused'),
        set: () => Effect.die('unused'),
      }),
    );
    const scriptedCodex = Layer.succeed(CodexSessions, {
      open: (options) => {
        opened.push(options);
        return {
          alive: () => true,
          close: () => {},
          interrupt: () => Promise.resolve(),
          // Codex reports a call whole, when it makes it; the session passes that on as parts.
          send: async (_message, onPart) => {
            const params = { sessionId: 's', text: 'It is noon.' };
            onPart({ type: 'tool-params-start', id: 'x1', name: 'respond' });
            onPart({ type: 'tool-params-delta', id: 'x1', delta: JSON.stringify(params) });
            onPart({ type: 'tool-params-end', id: 'x1' });
            onPart({ type: 'tool-call', id: 'x1', name: 'respond', params });
            results.push((await options.call('respond', params, 'x1')).text);
          },
        };
      },
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('s', say('Sam', 'Coral, what time is it'));
        yield* Effect.sleep('300 millis');
      }).pipe(
        Effect.provide(
          stack(Layer.empty as never, mkdtempSync(join(tmpdir(), 'chorus-')), heard, 0, {
            models: plan,
          }).pipe(Layer.provide(scriptedCodex)),
        ),
      ),
    );
    // Nothing is opened until an agent has a turn: Codex starts a process per turn.
    expect(opened).toHaveLength(1);
    expect(opened[0]!.home).toBe('/nowhere');
    expect(opened[0]!.tools.map((t) => t.name)).toEqual([
      'respond',
      'bash',
      'show',
      'show_session',
      'open_view',
      'move_lines',
      'share_accounts',
      'start_work',
      'own_session',
      'page',
    ]);
    expect(opened[0]!.system).toContain('You are Coral');
    expect(heard).toEqual(['It is noon.']);
    expect(results).toEqual(['Spoken: "It is noon."']);
  });

  it('runs a turn through Claude Code: speech starts from the streamed arguments, and the tool reports what was said', async () => {
    const heard: string[] = [];
    const opened: ClaudeCodeSessionOptions[] = [];
    const results: string[] = [];
    const sent: string[] = [];
    const subscription = Layer.succeed(
      AgentModels,
      AgentModels.of({
        engine: (role) =>
          Effect.succeed({
            kind: 'claude-code',
            key: role,
            label: 'claude/test',
            model: 'test',
            webSearch: true,
            token: Redacted.make('token'),
          }),
        settings: () => {
          const choice = { provider: 'claude', model: 'test', webSearch: true } as const;
          return { speaker: choice, worker: choice, pages: choice };
        },
        catalog: Effect.die('unused'),
        set: () => Effect.die('unused'),
      }),
    );
    const scriptedClaude = Layer.succeed(ClaudeCode, {
      open: (options) => {
        opened.push(options);
        return {
          alive: () => true,
          close: () => {},
          interrupt: () => Promise.resolve(),
          send: async (message, onPart) => {
            sent.push(message);
            const json = JSON.stringify({ sessionId: 's', text: 'It is noon. Anything else?' });
            onPart({ type: 'tool-params-start', id: 'c1', name: 'respond' });
            onPart({ type: 'tool-params-delta', id: 'c1', delta: json.slice(0, 30) });
            onPart({ type: 'tool-params-delta', id: 'c1', delta: json.slice(30) });
            onPart({ type: 'tool-params-end', id: 'c1' });
            onPart({ type: 'tool-call', id: 'c1', name: 'respond', params: JSON.parse(json) });
            // Claude Code runs the tool as soon as the call is written.
            const result = await options.call('respond', JSON.parse(json), 'c1');
            results.push(result.text);
            onPart({
              type: 'finish',
              usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
            });
          },
        };
      },
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* Effect.sleep('20 millis');
        yield* inbox.append('s', say('Sam', 'Coral, what time is it?'));
        yield* Effect.sleep('250 millis');
      }).pipe(
        Effect.provide(
          stack(Layer.empty as never, mkdtempSync(join(tmpdir(), 'chorus-')), heard, 0, {
            models: subscription,
          }).pipe(Layer.provide(scriptedClaude)),
        ),
      ),
    );
    // The speaker and the worker started with the runtime each opened a session before
    // any turn, with their own tools and web search.
    const workerTools = [
      'bash',
      'web_fetch',
      'progress',
      'show',
      'preview',
      'view_image',
      'page',
      'handoff',
    ];
    expect(opened.map((o) => o.tools.map((t) => t.name))).toEqual([
      [
        'respond',
        'bash',
        'show',
        'show_session',
        'open_view',
        'move_lines',
        'share_accounts',
        'start_work',
        'own_session',
        'page',
      ],
      workerTools,
    ]);
    expect(opened[0]!.webSearch).toBe(true);
    expect(opened[0]!.system).toContain('search the web yourself');
    expect(opened[0]!.tools[0]!.inputSchema).toMatchObject({ required: ['sessionId', 'text'] });
    expect(sent[0]).toContain('what time is it');
    // Spoken once, from the streamed arguments; the tool call found that speech and waited for it.
    expect(heard).toEqual(['It is noon.', 'Anything else?']);
    expect(results).toEqual(['Spoken: "It is noon. Anything else?"']);
  });
});
