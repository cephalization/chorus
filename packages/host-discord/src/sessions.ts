import { randomUUID } from 'node:crypto';
import { Hooks, unknownRoomContext, type SessionEndReason, type SessionRef } from '@chorus/core';
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  FiberMap,
  Layer,
  Option,
  Queue,
  Scope,
  Semaphore,
  Stream,
} from 'effect';
import { BotConfig, HOST } from './config.ts';
import { GuildState, type VoiceArrival, type VoiceDeparture } from './guild-state.ts';
import { metrics } from './metrics.ts';
import { Playback } from './playback.ts';
import { VoiceTransport, type VoiceLink } from './voice.ts';

export type SessionState = 'connecting' | 'joined' | 'stopping';

export type SessionInfo = {
  readonly state: SessionState;
  readonly channelId: string;
  readonly generation: string;
  readonly since: number;
  readonly activeStreams: number;
  readonly optedOut: number;
};

export type JoinResult =
  | { readonly kind: 'joined'; readonly generation: string }
  | { readonly kind: 'already'; readonly generation: string }
  | { readonly kind: 'failed'; readonly reason: string };

/**
 * maxQueuedPackets: per-speaker queue (~20ms per packet) before the stream is dropped as a
 * gap. Opus packets are <= 1275 bytes, so 50 packets (~1s) also bounds memory to < 64 KiB.
 */
export const VoiceLimits = Context.Reference('@chorus/host-discord/VoiceLimits', {
  defaultValue: () => ({ maxStreamsPerGuild: 10, maxQueuedPackets: 50, connectTimeoutMs: 20_000 }),
});

type Session = {
  readonly guildId: string;
  readonly channelId: string;
  readonly generation: string;
  state: SessionState;
  readonly since: number;
  readonly scope: Scope.Closeable;
  readonly streams: FiberMap.FiberMap<string>;
  readonly remarks: Semaphore.Semaphore;
  readonly arrivals: FiberMap.FiberMap<string>;
  /** Done once onSessionStart has finished; participant hooks wait for it. */
  readonly started: Deferred.Deferred<void>;
};

/**
 * Owns at most one voice session per guild. Lifecycle changes per guild are serialized;
 * each session owns a Scope (connection, listeners, speaker fibers) and a generation so
 * stale callbacks from replaced sessions are ignored.
 */
export class Sessions extends Context.Service<
  Sessions,
  {
    readonly join: (guildId: string, channelId: string) => Effect.Effect<JoinResult>;
    readonly leave: (guildId: string) => Effect.Effect<boolean>;
    /** Leave by session id (the host-agnostic address); false if that session is not live. */
    readonly leaveSession: (sessionId: string) => Effect.Effect<boolean>;
    readonly get: (guildId: string) => Effect.Effect<Option.Option<SessionInfo>>;
    /** Returns and clears the last unexpected loss for a guild. */
    readonly takeLoss: (guildId: string) => Effect.Effect<Option.Option<string>>;
    readonly hasConsent: (guildId: string, userId: string) => boolean;
    readonly setConsent: (guildId: string, userId: string, on: boolean) => Effect.Effect<void>;
  }
>()('@chorus/host-discord/Sessions') {
  static readonly layer = Layer.effect(
    Sessions,
    Effect.gen(function* () {
      const transport = yield* VoiceTransport;
      const hooks = yield* Hooks;
      const config = yield* BotConfig;
      const guilds = yield* GuildState;
      const limits = yield* VoiceLimits;
      const playback = yield* Playback;
      const run = Effect.runForkWith(yield* Effect.context<never>());

      const sessions = new Map<string, Session>();
      const locks = new Map<string, Semaphore.Semaphore>();
      /** guildId -> userId -> explicit choice. In-memory only; lost on restart by design. */
      const consent = new Map<string, Map<string, boolean>>();
      const lastLoss = new Map<string, string>();
      let closed = false;

      const serialized =
        (guildId: string) =>
        <A, E, R>(self: Effect.Effect<A, E, R>) =>
          Effect.suspend(() => {
            let lock = locks.get(guildId);
            if (!lock) locks.set(guildId, (lock = Semaphore.makeUnsafe(1)));
            return lock.withPermit(self);
          });

      const isCurrent = (s: Session) => sessions.get(s.guildId)?.generation === s.generation;

      const ref = (s: Session): SessionRef => ({
        sessionId: s.generation,
        host: HOST,
        roomId: s.channelId,
        spaceId: s.guildId,
      });

      const hasConsent = (guildId: string, userId: string) =>
        consent.get(guildId)?.get(userId) ?? config.autoConsent;

      /** `connected`: whether the session can still play audio while onSessionEnd runs. */
      const stop = (s: Session, reason: SessionEndReason, connected: boolean) =>
        Effect.suspend(() => {
          s.state = 'stopping';
          const ending = hooks.onSessionEnd
            ? hooks.onSessionEnd({ ...ref(s), reason, connected }).pipe(
                Effect.timeout(reason === 'left' ? '12 seconds' : '3 seconds'),
                Effect.catchCause((cause) =>
                  Effect.logWarning('onSessionEnd failed', Cause.squash(cause)),
                ),
              )
            : Effect.void;
          return ending.pipe(
            Effect.ensuring(
              Effect.suspend(() => {
                if (isCurrent(s)) sessions.delete(s.guildId);
                // Interrupts speaker fibers, removes listeners, destroys the voice connection.
                return Scope.close(s.scope, Exit.void).pipe(
                  Effect.andThen(
                    Effect.logInfo('voice session teardown completed', {
                      guildId: s.guildId,
                      channelId: s.channelId,
                      sessionId: s.generation,
                      reason,
                    }),
                  ),
                );
              }),
            ),
          );
        });

      const onLost = (s: Session, reason: string) =>
        serialized(s.guildId)(
          Effect.suspend(() => {
            if (!isCurrent(s) || s.state === 'stopping') return Effect.void; // stale generation
            lastLoss.set(s.guildId, reason);
            return Effect.andThen(
              Effect.logWarning('voice session lost', { guildId: s.guildId, reason }),
              stop(s, 'lost', false),
            );
          }),
        );

      /** One consented speaker: bounded packet queue → hook. Overflow aborts as a gap. */
      const capture = (s: Session, link: VoiceLink, userId: string) =>
        Effect.gen(function* () {
          metrics.voiceStreams++;
          const queue = yield* Queue.bounded<Uint8Array, Cause.Done>(limits.maxQueuedPackets);
          const gap = yield* Deferred.make<void>();
          const speakerName = yield* guilds.displayName(s.guildId, userId);
          const source = yield* Effect.acquireRelease(
            Effect.sync(() => link.subscribe(userId, config.endSilenceMs)),
            (src) => Effect.sync(() => src.destroy()),
          );
          // Real-time UDP can't wait for slow consumers.
          source.on('data', (pkt: Buffer) => {
            if (!Queue.offerUnsafe(queue, pkt)) {
              metrics.voiceGaps++;
              Deferred.doneUnsafe(gap, Exit.void);
              return;
            }
            metrics.voicePackets++;
            metrics.voiceBytes += pkt.byteLength;
          });
          source.once('end', () => Queue.endUnsafe(queue));
          source.once('error', () => Queue.endUnsafe(queue));

          yield* hooks
            .onVoiceStream({
              ...ref(s),
              scope: s.scope,
              context: () =>
                Effect.gen(function* () {
                  if (!(yield* guilds.isReady)) return unknownRoomContext;
                  const selfId = yield* guilds.selfId;
                  if (!isCurrent(s) || s.state !== 'joined' || !hasConsent(s.guildId, userId))
                    return unknownRoomContext;
                  const count = guilds.occupancy(s.guildId, s.channelId);
                  const occupantCount =
                    count !== null && Number.isInteger(count) && count >= 0 ? count : null;
                  return {
                    occupantCount,
                    oneOnOne:
                      occupantCount === 2 &&
                      selfId !== userId &&
                      Option.getOrUndefined(guilds.voiceChannelOf(s.guildId, selfId)) ===
                        s.channelId &&
                      Option.getOrUndefined(guilds.voiceChannelOf(s.guildId, userId)) ===
                        s.channelId,
                  };
                }),
              leave: Effect.sync(() => {
                // Closing a scope from its own child would wait for that same child to exit.
                run(leave(s.guildId, s.generation));
              }),
              speakerId: userId,
              speakerName,
              speakerOwner: userId === config.ownerId,
              packets: Stream.fromQueue(queue),
              format: { codec: 'opus', container: 'raw-packets', clockRate: 48000 },
            })
            .pipe(
              Effect.raceFirst(Deferred.await(gap)),
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.void
                  : Effect.sync(() => metrics.voiceErrors++).pipe(
                      Effect.andThen(Effect.logError('onVoiceStream failed', cause)),
                    ),
              ),
            );
        }).pipe(Effect.scoped);

      const onSpeaking = (s: Session, link: VoiceLink, userId: string) =>
        Effect.gen(function* () {
          // Never subscribe before consent; re-check after the async bot lookup.
          const eligible = () =>
            isCurrent(s) && s.state === 'joined' && hasConsent(s.guildId, userId);
          if (!eligible() || (yield* FiberMap.has(s.streams, userId))) return;
          if (yield* guilds.isBot(s.guildId, userId)) return;
          if (!eligible() || (yield* FiberMap.has(s.streams, userId))) return;
          if ((yield* FiberMap.size(s.streams)) >= limits.maxStreamsPerGuild) {
            metrics.voiceRejected++;
            return;
          }
          yield* FiberMap.run(s.streams, userId, { onlyIfMissing: true })(capture(s, link, userId));
        });

      const onArrival = ({ guildId, channelId, userId }: VoiceArrival) =>
        Effect.gen(function* () {
          const s = sessions.get(guildId);
          if (!s || s.state !== 'joined' || s.channelId !== channelId || !hooks.onParticipantJoin)
            return;
          if ((yield* FiberMap.size(s.arrivals)) >= 10) return;
          const isPresent = Effect.sync(
            () =>
              isCurrent(s) &&
              s.state === 'joined' &&
              Option.getOrUndefined(guilds.voiceChannelOf(guildId, userId)) === channelId,
          );
          const greet = Effect.gen(function* () {
            if (userId === (yield* guilds.selfId) || (yield* guilds.isBot(guildId, userId))) return;
            yield* Deferred.await(s.started);
            const displayName = yield* guilds.displayName(guildId, userId);
            if (!(yield* isPresent)) return;
            yield* hooks.onParticipantJoin!({
              ...ref(s),
              participantId: userId,
              displayName,
              owner: userId === config.ownerId,
              isPresent,
            });
          }).pipe(
            (work) => s.remarks.withPermit(work),
            Effect.timeout('20 seconds'),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : Effect.logWarning('onParticipantJoin failed', Cause.squash(cause)),
            ),
          );
          yield* FiberMap.run(s.arrivals, userId, { onlyIfMissing: true })(greet);
        });

      const offArrival = guilds.onArrival((arrival) => void run(onArrival(arrival)));
      yield* Effect.addFinalizer(() => Effect.sync(offArrival));

      const join = (guildId: string, channelId: string) =>
        serialized(guildId)(
          Effect.gen(function* () {
            if (closed) return { kind: 'failed', reason: 'shutting down' } as const;
            const existing = sessions.get(guildId);
            if (existing?.channelId === channelId && existing.state === 'joined') {
              return { kind: 'already', generation: existing.generation } as const;
            }
            if (existing) yield* stop(existing, 'replaced', true);

            const scope = yield* Scope.make();
            const s: Session = {
              guildId,
              channelId,
              generation: randomUUID(),
              state: 'connecting',
              since: Date.now(),
              scope,
              remarks: Semaphore.makeUnsafe(1),
              streams: yield* FiberMap.make<string>().pipe(Scope.provide(scope)),
              arrivals: yield* FiberMap.make<string>().pipe(Scope.provide(scope)),
              started: yield* Deferred.make<void>(),
            };
            sessions.set(guildId, s);
            lastLoss.delete(guildId);

            const connected = yield* transport
              .connect({ guildId, channelId, selfDeaf: !config.voiceCapture })
              .pipe(
                Effect.timeoutOrElse({
                  duration: limits.connectTimeoutMs,
                  orElse: () => Effect.fail({ reason: 'timed out connecting to voice' }),
                }),
                Scope.provide(scope),
                Effect.result,
              );
            if (connected._tag === 'Failure') {
              if (isCurrent(s)) sessions.delete(guildId);
              yield* Scope.close(scope, Exit.void);
              return { kind: 'failed', reason: connected.failure.reason } as const;
            }
            const link = connected.success;
            s.state = 'joined';
            link.onLost((reason) => void run(onLost(s, reason)));
            yield* playback.register(s.generation, link);
            yield* Scope.addFinalizer(scope, playback.unregister(s.generation));
            if (config.voiceCapture) {
              const off = link.onSpeakingStart((userId) => void run(onSpeaking(s, link, userId)));
              yield* Scope.addFinalizer(scope, Effect.sync(off));
            }
            yield* Effect.forkIn(scope, { startImmediately: true })(
              (hooks.onSessionStart?.(ref(s)) ?? Effect.void).pipe(
                Effect.timeout('30 seconds'),
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.void
                    : Effect.logWarning('onSessionStart failed', Cause.squash(cause)),
                ),
                Effect.ensuring(Deferred.succeed(s.started, undefined)),
              ),
            );
            yield* Effect.logInfo('joined voice', { guildId, sessionId: s.generation });
            return { kind: 'joined', generation: s.generation } as const;
          }),
        );

      const leave = (guildId: string, generation?: string, reason: SessionEndReason = 'left') =>
        serialized(guildId)(
          Effect.suspend(() => {
            const s = sessions.get(guildId);
            if (!s || (generation !== undefined && s.generation !== generation))
              return Effect.succeed(false);
            return Effect.as(stop(s, reason, true), true);
          }),
        );

      const onDeparture = ({ guildId, channelId, userId }: VoiceDeparture) => {
        const s = sessions.get(guildId);
        if (!s || s.channelId !== channelId || s.state !== 'joined' || !hooks.onParticipantLeave)
          return;
        const handler = hooks.onParticipantLeave;
        const eligible = () =>
          isCurrent(s) &&
          s.state === 'joined' &&
          Option.getOrUndefined(guilds.voiceChannelOf(guildId, userId)) !== channelId;
        run(
          Effect.forkIn(s.scope)(
            s.remarks
              .withPermit(
                Effect.gen(function* () {
                  if (!eligible() || userId === (yield* guilds.selfId)) return;
                  if (yield* guilds.isBot(guildId, userId)) return;
                  yield* Deferred.await(s.started);
                  const displayName = yield* guilds.displayName(guildId, userId);
                  if (!eligible()) return;
                  yield* handler({
                    ...ref(s),
                    participantId: userId,
                    displayName,
                    isPresent: Effect.sync(() => !eligible()),
                  });
                }),
              )
              .pipe(
                Effect.timeout('12 seconds'),
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.void
                    : Effect.logWarning('onParticipantLeave failed', Cause.squash(cause)),
                ),
              ),
          ),
        );
      };
      const offDepartures = guilds.onVoiceDeparture(onDeparture);
      yield* Effect.addFinalizer(() => Effect.sync(offDepartures));

      yield* Effect.addFinalizer(() =>
        Effect.suspend(() => {
          closed = true;
          return Effect.forEach(
            [...sessions.keys()],
            (guildId) => leave(guildId, undefined, 'shutdown'),
            {
              concurrency: 'unbounded',
              discard: true,
            },
          );
        }),
      );

      return Sessions.of({
        join,
        leave,
        leaveSession: (sessionId) =>
          Effect.suspend(() => {
            const s = [...sessions.values()].find((x) => x.generation === sessionId);
            return s ? leave(s.guildId, sessionId) : Effect.succeed(false);
          }),
        get: (guildId) =>
          Effect.gen(function* () {
            const s = sessions.get(guildId);
            if (!s) return Option.none();
            const optedOut = [...(consent.get(guildId)?.values() ?? [])].filter((v) => !v).length;
            return Option.some({
              state: s.state,
              channelId: s.channelId,
              generation: s.generation,
              since: s.since,
              activeStreams: yield* FiberMap.size(s.streams),
              optedOut,
            });
          }),
        takeLoss: (guildId) =>
          Effect.sync(() => {
            const r = lastLoss.get(guildId);
            lastLoss.delete(guildId);
            return Option.fromNullishOr(r);
          }),
        hasConsent,
        setConsent: (guildId, userId, on) =>
          Effect.suspend(() => {
            let choices = consent.get(guildId);
            if (!choices) consent.set(guildId, (choices = new Map()));
            choices.set(userId, on);
            const s = sessions.get(guildId);
            // Revocation stops any in-flight capture immediately.
            return !on && s ? FiberMap.remove(s.streams, userId) : Effect.void;
          }),
      });
    }),
  );
}
