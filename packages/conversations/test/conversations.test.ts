import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiRoutes, Hooks, VoiceOutput, VoiceOutputError, unknownRoomContext } from '@chorus/core';
import { SpeechToText, TextToSpeech } from '@chorus/speech';
import { ConfigProvider, Effect, Fiber, Layer, Scope, Stream } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { ConversationsLive, Floor, Inbox, Speaker, spokenLine } from '../src/index.ts';
import { SessionRepoRoute, parseRepo, repoOf } from '../src/repo.ts';
import { echoRatio, isFiller, isSilenceFrame, sentences, speakable } from '../src/text.ts';

const collect = (parts: string[]) =>
  Effect.runPromise(Stream.runCollect(sentences(Stream.fromIterable(parts)))).then((c) => [...c]);

describe('text', () => {
  it('splits deltas into sentences without breaking decimals', async () => {
    expect(await collect(['Hi the', 're. It is 3.', '5 degrees! Bye'])).toEqual([
      'Hi there.',
      'It is 3.5 degrees!',
      'Bye',
    ]);
  });

  it('strips what a voice would read literally', () => {
    expect(speakable('**Sure** — see [the docs](https://x.y) 🎉')).toBe('Sure — see the docs');
  });

  it('recognizes noise', () => {
    expect(isSilenceFrame(Uint8Array.of(0xf8, 0xff, 0xfe))).toBe(true);
    expect(isFiller('Okay.')).toBe(true);
    expect(isFiller('Okay, do it')).toBe(false);
    expect(echoRatio('the weather is nice', 'I think the weather is nice today')).toBe(1);
  });
});

/** A fake host output: clips "play" until released (or instantly), and can be stopped. */
const fakeOutput = (hold = false) => {
  const played: string[] = [];
  let release: (() => void) | undefined;
  const layer = Layer.succeed(
    VoiceOutput,
    VoiceOutput.of({
      play: (sessionId, ogg) =>
        sessionId === 'gone'
          ? Effect.fail(new VoiceOutputError({ reason: 'session ended' }))
          : Effect.callback<void>((resume) => {
              played.push(new TextDecoder().decode(ogg));
              if (!hold) resume(Effect.void);
              else release = () => resume(Effect.void);
            }),
      stop: () => Effect.void,
      isPlaying: () => false,
    }),
  );
  return { layer, played, release: () => release?.() };
};

const speech = (heard: string[] = []) =>
  Layer.mergeAll(
    Layer.succeed(
      TextToSpeech,
      TextToSpeech.of({ synthesize: (text) => Effect.succeed(new TextEncoder().encode(text)) }),
    ),
    Layer.succeed(
      SpeechToText,
      SpeechToText.of({ transcribe: () => Effect.sync(() => heard.shift() ?? '') }),
    ),
  );

const config = (env: Record<string, string> = {}) =>
  Layer.succeed(ConfigProvider.ConfigProvider, ConfigProvider.fromEnvRecord(env));

const stack = (output: Layer.Layer<VoiceOutput>, heard: string[] = [], env = {}) =>
  Layer.mergeAll(ConversationsLive, Floor.layer).pipe(
    Layer.provideMerge(Layer.mergeAll(Inbox.memory, speech(heard), output)),
    Layer.provide(config(env)),
  );

/** 20 ms of "voiced" Opus (CELT, one frame). */
const voiced = (n: number) => Array.from({ length: n }, () => Uint8Array.of(0xfc, 1, 2, 3));

describe('Speaker', () => {
  it('speaks sentence by sentence and records what was said', async () => {
    const out = fakeOutput();
    const [result, events] = await Effect.runPromise(
      Effect.gen(function* () {
        const speaker = yield* Speaker;
        const result = yield* speaker.say('s', Stream.make('Hello ', 'there. How are', ' you?'));
        return [result, yield* (yield* Inbox).read('s')] as const;
      }).pipe(Effect.provide(stack(out.layer))),
    );
    expect(out.played).toEqual(['Hello there.', 'How are you?']);
    expect(result).toEqual({ spoken: 'Hello there. How are you?', interrupted: false });
    expect(events).toMatchObject([{ type: 'said', text: 'Hello there. How are you?' }]);
    expect(events[0]).not.toHaveProperty('interrupted');
  });

  it('marks speech that was cut off, and lets the next call go ahead', async () => {
    const out = fakeOutput(true);
    const [first, events] = await Effect.runPromise(
      Effect.gen(function* () {
        const speaker = yield* Speaker;
        const fiber = yield* Effect.forkChild(speaker.say('s', 'One. Two. Three.'));
        yield* Effect.sleep('30 millis');
        expect(speaker.isSpeaking('s')).toBe(true);
        yield* speaker.stop('s');
        const first = yield* Fiber.join(fiber);
        expect(speaker.isSpeaking('s')).toBe(false);
        return [first, yield* (yield* Inbox).read('s')] as const;
      }).pipe(Effect.provide(stack(out.layer))),
    );
    expect(first).toEqual({ spoken: 'One.', interrupted: true });
    expect(events).toMatchObject([{ type: 'said', text: 'One.', interrupted: true }]);
  });

  it('yields the floor to someone who keeps talking before the first word', async () => {
    const out = fakeOutput();
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const floor = yield* Floor;
        floor.noteClip('s', 'u1', true);
        floor.begin('s', 'u1', 'Sam').handle.voicedMs = 2_000;
        return yield* (yield* Speaker).say('s', 'Never mind.');
      }).pipe(Effect.provide(stack(out.layer))),
    );
    expect(result).toEqual({ spoken: '', interrupted: false, yieldedTo: 'Sam' });
    expect(out.played).toEqual([]);
  });

  it('ignores an open mic that has only produced noise', async () => {
    const out = fakeOutput();
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const floor = yield* Floor;
        floor.noteClip('s', 'u1', false);
        floor.begin('s', 'u1', 'Sam').handle.voicedMs = 2_000;
        return yield* (yield* Speaker).say('s', 'Still here.');
      }).pipe(Effect.provide(stack(out.layer))),
    );
    expect(result.spoken).toBe('Still here.');
  });

  it('fails when the session is gone', async () => {
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        return yield* (yield* Speaker).say('gone', 'Anyone?');
      }).pipe(Effect.provide(stack(fakeOutput().layer))),
    );
    expect(exit._tag).toBe('Failure');
  });
});

describe('Listener', () => {
  const hear = (packets: Uint8Array[], speakerId = 'u1') =>
    Effect.gen(function* () {
      const hooks = yield* Hooks;
      const scope = yield* Scope.make();
      yield* hooks.onVoiceStream({
        sessionId: 's',
        host: 'test',
        roomId: 'r',
        context: () => Effect.succeed(unknownRoomContext),
        scope,
        leave: Effect.void,
        speakerId,
        speakerName: `name-${speakerId}`,
        packets: Stream.fromIterable(packets),
        format: { codec: 'opus', container: 'raw-packets', clockRate: 48000 },
      });
      yield* Effect.sleep('20 millis'); // transcription is handed off to the session scope
    });

  it('writes speech to the inbox and drops clicks, fillers and echo', async () => {
    const out = fakeOutput();
    const heard = ['What time is it?', 'Okay.', 'it is noon right now', ''];
    const events = await Effect.runPromise(
      Effect.gen(function* () {
        const hooks = yield* Hooks;
        const ref = { sessionId: 's', host: 'test', roomId: 'r' };
        yield* hooks.onSessionStart!(ref);
        yield* hear(voiced(10)); // 200 ms: too short to transcribe at all
        yield* hear(voiced(50));
        yield* hear(voiced(40)); // a lone filler from a short clip
        yield* (yield* Speaker).say('s', 'It is noon right now.');
        yield* hear(voiced(60)); // the agent's own words coming back
        yield* hear(voiced(60)); // unrecognizable
        yield* hooks.onSessionEnd!({ ...ref, reason: 'left', connected: true });
        return yield* (yield* Inbox).read('s');
      }).pipe(Effect.provide(stack(out.layer, heard))),
    );
    expect(heard).toEqual([]);
    expect(events.map((e) => e.type)).toEqual([
      'session_started',
      'utterance',
      'said',
      'session_ended',
    ]);
    expect(events[1]).toMatchObject({
      speakerId: 'u1',
      speaker: 'name-u1',
      text: 'What time is it?',
      voicedMs: 1000,
    });
  });

  it('stops the agent on sustained speech when hard barge-in is on', async () => {
    const out = fakeOutput(true);
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild((yield* Speaker).say('s', 'One. Two.'));
        yield* Effect.sleep('30 millis');
        yield* hear(voiced(30));
        return yield* Fiber.join(fiber);
      }).pipe(
        Effect.provide(stack(out.layer, ['stop'], { VOICE_HARD_BARGE_IN_MS: '400' })),
        Effect.timeout('2 seconds'),
      ),
    );
    expect(result).toEqual({ spoken: 'One.', interrupted: true });
  });
});

describe('Inbox.files', () => {
  it('appends one JSON line per event under CHORUS_HOME/conversations', async () => {
    const home = mkdtempSync(join(tmpdir(), 'chorus-'));
    const events = await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        yield* inbox.append('a/../b', { type: 'said', t: 1, text: 'hi' });
        yield* inbox.append('a/../b', { type: 'session_ended', t: 2, reason: 'left' });
        expect(yield* inbox.read('missing')).toEqual([]);
        return yield* inbox.read('a/../b');
      }).pipe(Effect.provide(Inbox.files), Effect.provide(config({ CHORUS_HOME: home }))),
    );
    expect(events).toHaveLength(2);
    const text = readFileSync(join(home, 'conversations', 'a____b.jsonl'), 'utf8');
    expect(text.split('\n')).toEqual([
      '{"type":"said","t":1,"text":"hi"}',
      '{"type":"session_ended","t":2,"reason":"left"}',
      '',
    ]);
  });
});

describe('session repository', () => {
  it('reads owner/name from that form and from GitHub addresses', () => {
    expect(parseRepo('acme/widgets')).toBe('acme/widgets');
    expect(parseRepo(' https://github.com/acme/widgets.git ')).toBe('acme/widgets');
    expect(parseRepo('git@github.com:acme/widgets.git')).toBe('acme/widgets');
    expect(parseRepo('https://github.com/acme/widgets/pull/3')).toBe('acme/widgets');
    expect(parseRepo('widgets')).toBeUndefined();
    expect(parseRepo('acme/widgets/extra')).toBeUndefined();
    expect(parseRepo('acme/wid gets')).toBeUndefined();
    expect(parseRepo('../etc')).toBeUndefined();
  });

  it('records a change as an event, once, and removes it with an empty value', async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const inbox = yield* Inbox;
        const routes = yield* ApiRoutes;
        yield* inbox.append('s1', { type: 'session_started', t: 1, host: 'web', roomId: 'Room' });
        const put = (body: unknown) =>
          Effect.promise(() =>
            routes.find('/api/session-repo')!({
              method: 'PUT',
              url: new URL('http://ops/api/session-repo'),
              header: (name) => (name === 'x-chorus-user-name' ? 'Sam%20Lee' : undefined),
              json: () => Promise.resolve(body),
            }),
          );
        const set = yield* put({ sessionId: 's1', repo: 'https://github.com/acme/widgets' });
        const again = yield* put({ sessionId: 's1', repo: 'acme/widgets' });
        const tagged = repoOf(yield* inbox.read('s1'));
        const bad = yield* put({ sessionId: 's1', repo: 'not a repo' });
        const missing = yield* put({ sessionId: 'nope', repo: 'acme/widgets' });
        yield* put({ sessionId: 's1', repo: '' });
        return { set, again, tagged, bad, missing, events: yield* inbox.read('s1') };
      }).pipe(
        Effect.provide(
          SessionRepoRoute.pipe(Layer.provideMerge(Layer.mergeAll(Inbox.memory, ApiRoutes.layer))),
        ),
      ),
    );
    expect(result.set).toEqual({ status: 200, body: { repo: 'acme/widgets' } });
    expect(result.again.status).toBe(200);
    expect(result.tagged).toBe('acme/widgets');
    expect(result.bad.status).toBe(400);
    expect(result.missing.status).toBe(404);
    expect(result.events.filter((e) => e.type === 'repo')).toMatchObject([
      { repo: 'acme/widgets', by: 'Sam Lee' },
      { repo: null, by: 'Sam Lee' },
    ]);
    expect(repoOf(result.events)).toBeUndefined();
  });
});

describe('spokenLine', () => {
  it('is what people said or typed and what the agent said aloud, here and nowhere else', () => {
    const heard = {
      type: 'utterance',
      t: 5,
      speakerId: 'u1',
      speaker: 'Tony',
      text: 'Hi',
      voicedMs: 900,
    } as const;
    expect(spokenLine('main', heard, 'Coral')).toEqual({
      sessionId: 'main',
      t: 5,
      speaker: 'Tony',
      text: 'Hi',
      agent: false,
      speakerId: 'u1',
    });
    expect(spokenLine('main', { ...heard, typed: true, voicedMs: 0 }, 'Coral')?.typed).toBe(true);
    expect(spokenLine('s1', { ...heard, copiedFrom: 'main' }, 'Coral')).toBeUndefined();
    expect(spokenLine('s1', { ...heard, movedFrom: 'main' }, 'Coral')).toBeUndefined();
    expect(spokenLine('main', { type: 'said', t: 6, text: 'Hello.' }, 'Coral')).toEqual({
      sessionId: 'main',
      t: 6,
      speaker: 'Coral',
      text: 'Hello.',
      agent: true,
    });
    expect(
      spokenLine(
        'main',
        { type: 'session_started', t: 1, host: 'web', roomId: 'Main room' },
        'Coral',
      ),
    ).toBeUndefined();
  });
});
