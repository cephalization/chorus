import { PassThrough } from 'node:stream';
import { Hooks, type Handlers, type VoiceInput } from '@chorus/core';
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  Option,
  Scope,
  Stream,
} from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { BotConfig } from '../src/config.ts';
import { GuildState, type VoiceArrival, type VoiceDeparture } from '../src/guild-state.ts';
import { Playback } from '../src/playback.ts';
import { Sessions, VoiceLimits } from '../src/sessions.ts';
import { VoiceConnectError, VoiceTransport, type VoiceLink } from '../src/voice.ts';

class FakeLink implements VoiceLink {
  speaking = new Set<(id: string) => void>();
  streams = new Map<string, PassThrough>();
  lost?: (r: string) => void;
  destroyed = false;
  subscribeCount = 0;
  startCount = 0;
  startError?: Error;
  startWork: Effect.Effect<void> = Effect.void;
  start() {
    return Effect.suspend(() => {
      this.startCount++;
      return this.startError ? Effect.fail(this.startError) : this.startWork;
    });
  }
  readonly channelId: string;
  constructor(channelId: string) {
    this.channelId = channelId;
  }
  onSpeakingStart(cb: (id: string) => void) {
    this.speaking.add(cb);
    return () => void this.speaking.delete(cb);
  }
  subscribe(id: string) {
    this.subscribeCount++;
    const s = new PassThrough({ objectMode: true });
    this.streams.set(id, s);
    return s;
  }
  onLost(cb: (r: string) => void) {
    this.lost = cb;
  }
  played: Uint8Array[] = [];
  play(ogg: Uint8Array) {
    this.played.push(ogg);
    return Promise.resolve();
  }
  stop() {}
  isPlaying() {
    return false;
  }
  speak(id: string) {
    for (const cb of this.speaking) cb(id);
  }
}

const tick = Effect.sleep('10 millis');

type Opts = {
  capture?: boolean;
  autoConsent?: boolean;
  failConnect?: string;
  failStart?: boolean;
  startWork?: Effect.Effect<void>;
  voiceState?: { ready: boolean; count: number | null; channels: Map<string, string> };
  onVoiceStream?: Handlers['onVoiceStream'];
  onSessionEnd?: Handlers['onSessionEnd'];
  onParticipantLeave?: Handlers['onParticipantLeave'];
  onParticipantJoin?: Handlers['onParticipantJoin'];
};

function harness(opts: Opts = {}) {
  const departures = new Set<(event: VoiceDeparture) => void>();
  const links: FakeLink[] = [];
  let arrivalListener: ((arrival: VoiceArrival) => void) | undefined;
  const channels = opts.voiceState?.channels ?? new Map<string, string>();
  const arrive = (userId: string, channelId = 'c', guildId = 'g') => {
    channels.set(userId, channelId);
    arrivalListener?.({ guildId, channelId, userId });
  };
  const inputs: VoiceInput[] = [];
  const transport = Layer.succeed(
    VoiceTransport,
    VoiceTransport.of({
      connect: ({ channelId }) =>
        opts.failConnect
          ? Effect.fail(new VoiceConnectError({ reason: opts.failConnect }))
          : Effect.acquireRelease(
              Effect.sync(() => {
                const l = new FakeLink(channelId);
                if (opts.failStart) l.startError = new Error('missing audio');
                if (opts.startWork) l.startWork = opts.startWork;
                links.push(l);
                return l;
              }),
              (l) => Effect.sync(() => void (l.destroyed = true)),
            ),
    }),
  );
  const guilds = Layer.succeed(
    GuildState,
    GuildState.of({
      onVoiceDeparture: (listener) => {
        departures.add(listener);
        return () => void departures.delete(listener);
      },
      onArrival: (listener) => {
        arrivalListener = listener;
        return () => {
          arrivalListener = undefined;
        };
      },
      selfId: Effect.succeed('self'),
      isReady: Effect.sync(() => opts.voiceState?.ready ?? true),
      voiceChannelOf: (_g, userId) => Option.fromNullishOr(channels.get(userId)),
      occupancy: () => (opts.voiceState ? opts.voiceState.count : 0),
      isBot: (_g, u) => Effect.succeed(u.startsWith('bot')),
      displayName: (_g, u) => Effect.succeed(`name-${u}`),
    }),
  );
  const hooks = Hooks.layer({
    // The session that just connected owns the newest link.
    onSessionStart: () => Effect.suspend(() => links.at(-1)!.start()),
    onSessionEnd: opts.onSessionEnd,
    onParticipantLeave: opts.onParticipantLeave,
    onParticipantJoin: opts.onParticipantJoin,
    onVoiceStream:
      opts.onVoiceStream ??
      ((input) =>
        Effect.sync(() => inputs.push(input)).pipe(Effect.andThen(Stream.runDrain(input.packets)))),
  });
  const layer = Sessions.layer.pipe(
    Layer.provide([
      transport,
      guilds,
      Playback.layer,
      hooks,
      BotConfig.layerTest({
        voiceCapture: opts.capture ?? true,
        autoConsent: opts.autoConsent ?? false,
      }),
      Layer.succeed(VoiceLimits, {
        maxStreamsPerGuild: 2,
        maxQueuedPackets: 3,
        connectTimeoutMs: 1000,
      }),
    ]),
  );
  return {
    arrive,
    channels,
    links,
    inputs,
    layer,
    depart: (userId: string, channelId = 'c', guildId = 'g') => {
      for (const listener of departures) listener({ guildId, channelId, userId });
    },
    departures,
  };
}

const run = <A>(h: ReturnType<typeof harness>, f: (s: Sessions['Service']) => Effect.Effect<A>) =>
  Effect.runPromise(
    Effect.provide(
      Effect.gen(function* () {
        return yield* f(yield* Sessions);
      }),
      h.layer,
    ),
  );

describe('Sessions', () => {
  it('serializes arrivals with departures and waits for entrance playback', async () => {
    const entryDone = Deferred.makeUnsafe<void>();
    const arrivalStarted = Deferred.makeUnsafe<void>();
    const arrivalDone = Deferred.makeUnsafe<void>();
    const seen: string[] = [];
    const h = harness({
      startWork: Deferred.await(entryDone),
      onParticipantJoin: () =>
        Effect.sync(() => {
          seen.push('arrival');
        }).pipe(
          Effect.andThen(Deferred.succeed(arrivalStarted, undefined)),
          Effect.andThen(Deferred.await(arrivalDone)),
        ),
      onParticipantLeave: () =>
        Effect.sync(() => {
          seen.push('departure');
        }),
    });
    await run(h, (s) =>
      Effect.gen(function* () {
        yield* s.join('g', 'c');
        h.arrive('human');
        yield* tick;
        h.depart('gone');
        yield* tick;
        expect(seen).toEqual([]);
        yield* Deferred.succeed(entryDone, undefined);
        yield* Deferred.await(arrivalStarted);
        yield* tick;
        expect(seen).toEqual(['arrival']);
        yield* Deferred.succeed(arrivalDone, undefined);
        yield* tick;
        expect(seen).toEqual(['arrival', 'departure']);
      }),
    );
  });

  it('greets humans only in its joined channel, independently of capture and consent', async () => {
    const greeted: string[] = [];
    const h = harness({
      capture: false,
      onParticipantJoin: (input) =>
        Effect.sync(() => {
          greeted.push(`${input.sessionId}:${input.displayName}`);
        }),
    });
    await run(h, (s) =>
      Effect.gen(function* () {
        h.arrive('before');
        const joined = yield* s.join('g', 'c');
        expect(joined.kind).toBe('joined');
        h.arrive('self');
        h.arrive('bot-other');
        h.arrive('elsewhere', 'other');
        h.arrive('other-guild', 'c', 'other');
        h.arrive('human');
        yield* tick;
        expect(greeted).toEqual([
          `${joined.kind === 'joined' ? joined.generation : ''}:name-human`,
        ]);
        yield* s.leave('g');
        h.arrive('after');
        yield* tick;
        expect(greeted).toHaveLength(1);
      }),
    );
  });

  it('waits for entrance playback, drops departed arrivals, and cancels greetings on leave', async () => {
    const entryDone = Deferred.makeUnsafe<void>();
    const greetingStarted = Deferred.makeUnsafe<void>();
    const greetingStopped = Deferred.makeUnsafe<void>();
    const greeted: string[] = [];
    const h = harness({
      startWork: Deferred.await(entryDone),
      onParticipantJoin: (input) =>
        Effect.sync(() => greeted.push(input.participantId)).pipe(
          Effect.andThen(Deferred.succeed(greetingStarted, undefined)),
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Deferred.succeed(greetingStopped, undefined)),
        ),
    });
    await run(h, (s) =>
      Effect.gen(function* () {
        yield* s.join('g', 'c');
        h.arrive('departed');
        h.arrive('human');
        yield* tick;
        expect(greeted).toEqual([]);
        h.channels.delete('departed');
        yield* Deferred.succeed(entryDone, undefined);
        yield* Deferred.await(greetingStarted);
        expect(greeted).toEqual(['human']);
        yield* s.leave('g');
        yield* Deferred.await(greetingStopped);
      }),
    );
  });

  it('remarks only on human departures from the live channel, even with capture off', async () => {
    const seen: unknown[] = [];
    const h = harness({
      capture: false,
      onParticipantLeave: ({ isPresent, ...input }) =>
        Effect.sync(() => void seen.push({ ...input, present: typeof isPresent })),
    });
    await run(h, (s) =>
      Effect.gen(function* () {
        yield* s.join('g', 'c');
        const generation = Option.getOrThrow(yield* s.get('g')).generation;
        h.depart('u1');
        h.depart('bot1');
        h.depart('self');
        h.depart('u2', 'other');
        h.depart('u2', 'c', 'other');
        yield* tick;
        expect(seen).toEqual([
          {
            host: 'discord',
            spaceId: 'g',
            roomId: 'c',
            sessionId: generation,
            participantId: 'u1',
            displayName: 'name-u1',
            present: 'object',
          },
        ]);
        yield* s.leave('g');
        h.depart('u2');
        yield* tick;
        expect(seen).toHaveLength(1);
      }),
    );
    expect(h.departures.size).toBe(0);
  });

  it('serializes departure remarks and cancels them when the session is replaced', async () => {
    const seen: string[] = [];
    let interrupted = false;
    const h = harness({
      onParticipantLeave: ({ participantId: userId }) =>
        Effect.sync(() => void seen.push(userId)).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              interrupted = true;
            }),
          ),
        ),
    });
    await run(h, (s) =>
      Effect.gen(function* () {
        yield* s.join('g', 'c');
        h.depart('u1');
        h.depart('u2');
        yield* tick;
        expect(seen).toEqual(['u1']);
        yield* s.join('g', 'new');
        yield* tick;
        expect(interrupted).toBe(true);
        expect(seen).toEqual(['u1']);
      }),
    );
  });

  it('reports every session end before teardown, with why it ended', async () => {
    const ended: string[] = [];
    const h = harness({
      onSessionEnd: ({ reason, connected, roomId }) =>
        Effect.sync(() => {
          ended.push(`${roomId}:${reason}:${connected}`);
          expect(h.links.find((l) => l.channelId === roomId)!.destroyed).toBe(false);
        }),
    });
    await run(h, (sessions) =>
      Effect.gen(function* () {
        yield* sessions.join('g', 'a');
        yield* sessions.leave('g');
        expect(ended).toEqual(['a:left:true']);
        expect(h.links[0]!.destroyed).toBe(true);
        yield* sessions.join('g', 'b');
        yield* sessions.join('g', 'c');
        expect(ended).toEqual(['a:left:true', 'b:replaced:true']);
        h.links[2]!.lost?.('kicked');
        yield* tick;
        expect(ended).toEqual(['a:left:true', 'b:replaced:true', 'c:lost:false']);
        const joined = yield* sessions.join('g', 'd');
        expect(yield* sessions.leaveSession('not-a-session')).toBe(false);
        expect(joined.kind === 'joined' && (yield* sessions.leaveSession(joined.generation))).toBe(
          true,
        );
        yield* sessions.join('g', 'e');
      }),
    );
    expect(ended.slice(3)).toEqual(['d:left:true', 'e:shutdown:true']);
    expect(h.links.every((l) => l.destroyed)).toBe(true);
  });

  it('join is idempotent and switching stops the old session first', async () => {
    const h = harness();
    await run(h, (s) =>
      Effect.gen(function* () {
        expect((yield* s.join('g', 'c1')).kind).toBe('joined');
        expect((yield* s.join('g', 'c1')).kind).toBe('already');
        expect(h.links).toHaveLength(1);
        expect(h.links[0]!.startCount).toBe(1);
        yield* s.join('g', 'c2');
        expect(h.links[0]!.destroyed).toBe(true);
        expect(h.links[1]!.startCount).toBe(1);
        expect(Option.getOrThrow(yield* s.get('g')).channelId).toBe('c2');
      }),
    );
  });

  it('serializes concurrent joins into one connection', async () => {
    const h = harness();
    const kinds = await run(h, (s) =>
      Effect.all([s.join('g', 'c'), s.join('g', 'c'), s.join('g', 'c')], {
        concurrency: 'unbounded',
      }),
    );
    expect(kinds.map((r) => r.kind)).toEqual(['joined', 'already', 'already']);
    expect(h.links).toHaveLength(1);
    expect(h.links[0]!.startCount).toBe(1);
  });

  it('plays on re-entry with capture off and keeps the session if playback fails', async () => {
    const h = harness({ capture: false, failStart: true });
    await run(h, (s) =>
      Effect.gen(function* () {
        expect((yield* s.join('g', 'c')).kind).toBe('joined');
        expect(h.links[0]!.startCount).toBe(1);
        expect(h.links[0]!.speaking.size).toBe(0);
        yield* s.leave('g');
        expect((yield* s.join('g', 'c')).kind).toBe('joined');
        expect(h.links[1]!.startCount).toBe(1);
      }),
    );
  });

  it('reports connect failures and leaves no session', async () => {
    const h = harness({ failConnect: 'no udp' });
    await run(h, (s) =>
      Effect.gen(function* () {
        expect(yield* s.join('g', 'c')).toEqual({ kind: 'failed', reason: 'no udp' });
        expect(Option.isNone(yield* s.get('g'))).toBe(true);
      }),
    );
  });

  it('ignores stale loss callbacks from replaced generations', async () => {
    const h = harness();
    await run(h, (s) =>
      Effect.gen(function* () {
        yield* s.join('g', 'c1');
        yield* s.join('g', 'c2');
        h.links[0]!.lost?.('old');
        yield* tick;
        expect(Option.getOrThrow(yield* s.get('g')).channelId).toBe('c2');
        h.links[1]!.lost?.('kicked');
        yield* tick;
        expect(Option.isNone(yield* s.get('g'))).toBe(true);
        expect(h.links[1]!.destroyed).toBe(true);
        expect(yield* s.takeLoss('g')).toEqual(Option.some('kicked'));
      }),
    );
  });

  it('never subscribes without consent, for bots, or with capture off', async () => {
    const h = harness();
    await run(h, (s) =>
      Effect.gen(function* () {
        yield* s.join('g', 'c');
        h.links[0]!.speak('u1');
        yield* s.setConsent('g', 'bot1', true);
        h.links[0]!.speak('bot1');
        yield* tick;
        expect(h.links[0]!.subscribeCount).toBe(0);
      }),
    );
    const off = harness({ capture: false });
    await run(off, (s) =>
      Effect.gen(function* () {
        yield* s.join('g', 'c');
        yield* s.setConsent('g', 'u1', true);
        off.links[0]!.speak('u1');
        yield* tick;
        expect(off.links[0]!.subscribeCount).toBe(0);
      }),
    );
  });

  it('auto-consent opts humans in until they explicitly opt out', async () => {
    const h = harness({ autoConsent: true });
    await run(h, (s) =>
      Effect.gen(function* () {
        yield* s.join('g', 'c');
        yield* s.setConsent('g', 'u2', false);
        h.links[0]!.speak('u1');
        h.links[0]!.speak('u2');
        h.links[0]!.speak('bot1');
        yield* tick;
        expect(h.links[0]!.subscribeCount).toBe(1);
        expect(Option.getOrThrow(yield* s.get('g')).optedOut).toBe(1);
      }),
    );
  });

  it('delivers per-speaker packet streams and isolates concurrent speakers', async () => {
    const h = harness();
    await run(h, (s) =>
      Effect.gen(function* () {
        yield* s.setConsent('g', 'u1', true);
        yield* s.setConsent('g', 'u2', true);
        yield* s.join('g', 'c');
        const l = h.links[0]!;
        l.speak('u1');
        l.speak('u2');
        yield* tick;
        l.speak('u1'); // duplicate start while active: ignored
        yield* tick;
        expect(l.subscribeCount).toBe(2);
        expect(h.inputs.map((i) => i.speakerId).sort()).toEqual(['u1', 'u2']);
        expect(h.inputs[0]!.format).toEqual({
          codec: 'opus',
          container: 'raw-packets',
          clockRate: 48000,
        });
        l.streams.get('u1')!.end();
        yield* tick;
        expect(Option.getOrThrow(yield* s.get('g')).activeStreams).toBe(1);
      }),
    );
  });

  it('caps concurrent streams per guild', async () => {
    const h = harness({ autoConsent: true });
    await run(h, (s) =>
      Effect.gen(function* () {
        yield* s.join('g', 'c');
        for (const u of ['u1', 'u2', 'u3']) {
          h.links[0]!.speak(u);
          yield* tick;
        }
        expect(h.links[0]!.subscribeCount).toBe(2);
      }),
    );
  });

  it('aborts a stream on overflow, revocation, and leave', async () => {
    let running = 0;
    const h = harness({
      autoConsent: true,
      // Slow consumer that never reads.
      onVoiceStream: () =>
        Effect.never.pipe(
          Effect.onInterrupt(() => Effect.sync(() => running--)),
          Effect.forkScoped,
          Effect.andThen(Effect.sync(() => running++)),
          Effect.andThen(Effect.never),
          Effect.scoped,
        ),
    });
    await run(h, (s) =>
      Effect.gen(function* () {
        yield* s.join('g', 'c');
        const l = h.links[0]!;
        l.speak('u1');
        yield* tick;
        expect(running).toBe(1);
        const src = l.streams.get('u1')!;
        for (let n = 0; n < 5; n++) src.write(Buffer.alloc(10));
        yield* tick;
        expect(running).toBe(0);
        expect(src.destroyed).toBe(true);

        l.speak('u1');
        yield* tick;
        expect(running).toBe(1);
        yield* s.setConsent('g', 'u1', false);
        yield* tick;
        expect(running).toBe(0);

        yield* s.setConsent('g', 'u1', true);
        l.speak('u1');
        yield* tick;
        expect(running).toBe(1);
        yield* s.leave('g');
        expect(running).toBe(0);
        expect(l.destroyed).toBe(true);
      }),
    );
  });

  it('voice leave closes the requesting session and cancels handed-off work without reconnecting', async () => {
    let interrupted = false;
    let requestLeave: VoiceInput['leave'] = Effect.void;
    const h = harness({
      autoConsent: true,
      onVoiceStream: (input) =>
        Effect.gen(function* () {
          requestLeave = input.leave;
          yield* Effect.forkIn(input.scope)(
            Effect.never.pipe(
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  interrupted = true;
                }),
              ),
            ),
          );
          yield* Stream.runDrain(input.packets);
          yield* input.leave;
        }),
    });
    await run(h, (s) =>
      Effect.gen(function* () {
        yield* s.join('g', 'c');
        h.links[0]!.speak('u1');
        yield* tick;
        h.links[0]!.streams.get('u1')!.end();
        yield* tick;
        expect(Option.isNone(yield* s.get('g'))).toBe(true);
        expect(interrupted).toBe(true);
        expect(h.links[0]!.destroyed).toBe(true);
        expect(h.links[0]!.speaking.size).toBe(0);
        expect(h.links).toHaveLength(1);
        yield* s.join('g', 'new');
        yield* requestLeave;
        yield* tick;
        expect(Option.getOrThrow(yield* s.get('g')).channelId).toBe('new');
        expect(h.links[1]!.destroyed).toBe(false);
      }),
    );
  });

  it('voice leave cancels entrance preparation without waiting for it to finish', async () => {
    let entranceCancelled = false;
    const h = harness({
      autoConsent: true,
      startWork: Effect.never.pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            entranceCancelled = true;
          }),
        ),
      ),
      onVoiceStream: (input) => Stream.runDrain(input.packets).pipe(Effect.andThen(input.leave)),
    });
    await run(h, (s) =>
      Effect.gen(function* () {
        expect((yield* s.join('g', 'c')).kind).toBe('joined');
        const link = h.links[0]!;
        expect(link.startCount).toBe(1);
        link.speak('u1');
        yield* tick;
        link.streams.get('u1')!.end();
        yield* tick;
        expect(Option.isNone(yield* s.get('g'))).toBe(true);
        expect(entranceCancelled).toBe(true);
        expect(link.destroyed).toBe(true);
        expect(h.links).toHaveLength(1);
      }).pipe(Effect.timeout('1 second'), Effect.orDie),
    );
  });

  it('logs teardown completion only after session resources finish closing', async () => {
    const h = harness({ autoConsent: true });
    const completed: unknown[] = [];
    const logger = Logger.make<unknown, void>(({ message }) => {
      if (Array.isArray(message) && message[0] === 'voice session teardown completed') {
        expect(h.links[0]!.destroyed).toBe(true);
        completed.push(message[1]);
      }
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const s = yield* Sessions;
        const release = yield* Deferred.make<void>();
        const closing = yield* Deferred.make<void>();
        yield* s.join('g', 'c');
        h.links[0]!.speak('u1');
        yield* tick;
        const input = h.inputs[0]!;
        yield* Scope.addFinalizer(
          input.scope,
          Deferred.succeed(closing, undefined).pipe(Effect.andThen(Deferred.await(release))),
        );
        const teardown = yield* Effect.forkChild(s.leave('g'));
        yield* Deferred.await(closing);
        expect(completed).toEqual([]);
        yield* Deferred.succeed(release, undefined);
        expect(yield* Fiber.join(teardown)).toBe(true);
        expect(completed).toEqual([
          { guildId: 'g', channelId: 'c', sessionId: input.sessionId, reason: 'left' },
        ]);
      }).pipe(
        Effect.provide(h.layer),
        Effect.provide(Logger.layer([logger])),
        Effect.timeout('1 second'),
      ),
    );
  });

  it('supplies fresh verified call counts without relying on recorded or consenting speakers', async () => {
    const voiceState = {
      ready: true,
      count: 2 as number | null,
      channels: new Map([
        ['self', 'c'],
        ['u1', 'c'],
      ]),
    };
    const h = harness({ voiceState, autoConsent: false });
    await run(h, (s) =>
      Effect.gen(function* () {
        yield* s.setConsent('g', 'u1', true);
        yield* s.join('g', 'c');
        h.links[0]!.speak('u1');
        yield* tick;
        const context = h.inputs[0]!.context;
        expect(yield* context()).toEqual({ occupantCount: 2, oneOnOne: true });
        voiceState.count = 3;
        voiceState.channels.set('unconsented-third', 'c');
        expect(yield* context()).toEqual({ occupantCount: 3, oneOnOne: false });
        voiceState.channels.delete('unconsented-third');
        voiceState.count = 2;
        for (const userId of ['self', 'u1']) {
          voiceState.channels.set(userId, 'elsewhere');
          expect(yield* context()).toEqual({ occupantCount: 2, oneOnOne: false });
          voiceState.channels.delete(userId);
          expect(yield* context()).toEqual({ occupantCount: 2, oneOnOne: false });
          voiceState.channels.set(userId, 'c');
        }
        for (const count of [null, NaN, 2.5, -1]) {
          voiceState.count = count;
          expect(yield* context()).toEqual({ occupantCount: null, oneOnOne: false });
        }
        voiceState.count = 2;
        voiceState.ready = false;
        expect(yield* context()).toEqual({ occupantCount: null, oneOnOne: false });
        voiceState.ready = true;
        yield* s.setConsent('g', 'u1', false);
        expect(yield* context()).toEqual({ occupantCount: null, oneOnOne: false });
        yield* s.setConsent('g', 'u1', true);
        expect(yield* context()).toEqual({ occupantCount: 2, oneOnOne: true });
        yield* s.join('g', 'different');
        expect(yield* context()).toEqual({ occupantCount: null, oneOnOne: false });
      }),
    );
  });

  it('handler failure stops only that stream', async () => {
    const h = harness({
      autoConsent: true,
      onVoiceStream: (input) => (input.speakerId === 'bad' ? Effect.fail('x') : Effect.never),
    });
    await run(h, (s) =>
      Effect.gen(function* () {
        yield* s.join('g', 'c');
        h.links[0]!.speak('bad');
        h.links[0]!.speak('ok');
        yield* tick;
        expect(Option.getOrThrow(yield* s.get('g')).activeStreams).toBe(1);
        expect(h.links[0]!.streams.get('bad')!.destroyed).toBe(true);
      }),
    );
  });

  it('layer teardown destroys sessions and rejects joins', async () => {
    const h = harness();
    await Effect.runPromise(
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const ctx = yield* Layer.buildWithScope(h.layer, scope);
        const s = Context.get(ctx, Sessions);
        yield* s.join('g1', 'c');
        yield* s.join('g2', 'c');
        yield* Scope.close(scope, Exit.void);
        expect(h.links.every((l) => l.destroyed)).toBe(true);
        expect((yield* s.join('g1', 'c')).kind).toBe('failed');
      }),
    );
  });
});
