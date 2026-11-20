import { Activity, VoiceOutput, type VoiceOutputError } from '@teno/core';
import { OI, TextToSpeech, kind, type SpeechOptions, type UpstreamError } from '@teno/speech';
import {
  Cause,
  Context,
  Data,
  Effect,
  Exit,
  Fiber,
  FiberMap,
  Layer,
  Option,
  Semaphore,
  Stream,
} from 'effect';
import { conversationConfig } from './config.ts';
import { Floor } from './floor.ts';
import { Inbox } from './inbox.ts';
import { hasWords, sentences, speakable } from './text.ts';

export type SayOptions = SpeechOptions & {
  /** Hold the first word at least this long (generation and synthesis proceed meanwhile). */
  readonly waitMs?: number | undefined;
};

export type SayResult = {
  /** What was actually spoken aloud, which may be less than what was asked. */
  readonly spoken: string;
  /** Stopped part-way (barge-in, `stop`, or the session ended). */
  readonly interrupted: boolean;
  /** Who took the floor before the first word, when the speech was dropped for it. */
  readonly yieldedTo?: string | undefined;
};

/** Someone took the floor before the agent's first word; the speech is dropped. */
class FloorTaken extends Data.TaggedError('FloorTaken')<{ readonly by: string }> {}

/**
 * The agent's mouth: text → sentences → speech (two syntheses in flight) → the session.
 * The first word waits for a gap in the conversation. Whatever was actually said is appended
 * to the conversation's inbox as a `said` event, flagged when it was cut off.
 */
export class Speaker extends Context.Service<
  Speaker,
  {
    /**
     * Say text in a session; a stream of deltas starts speaking as soon as the first sentence is
     * complete. One at a time per session: later calls wait their turn.
     */
    readonly say: (
      sessionId: string,
      text: string | Stream.Stream<string, UpstreamError>,
      options?: SayOptions,
    ) => Effect.Effect<SayResult, UpstreamError | VoiceOutputError>;
    /** Cut off whatever is being said in the session right now. */
    readonly stop: (sessionId: string) => Effect.Effect<void>;
    readonly isSpeaking: (sessionId: string) => boolean;
    /** The sentence being spoken right now, if any. */
    readonly saying: (sessionId: string) => string | undefined;
    /** The session is over: stop and release its bookkeeping. */
    readonly close: (sessionId: string) => Effect.Effect<void>;
  }
>()('@teno/conversations/Speaker') {
  static readonly layer = Layer.effect(
    Speaker,
    Effect.gen(function* () {
      const cfg = yield* conversationConfig;
      const tts = yield* TextToSpeech;
      const output = yield* VoiceOutput;
      const inbox = yield* Inbox;
      const floor = yield* Floor;
      const activity = yield* Activity;
      // Captured so spans don't depend on the caller's tracer (hosts run without one).
      const tracer = yield* Effect.tracer;
      const speaking = yield* FiberMap.make<string>();
      const turns = new Map<string, Semaphore.Semaphore>();

      /**
       * Hold until `readyAt` and a gap in the conversation. Returns who took the floor if someone
       * talked for `yieldMs` (what the agent was about to say was decided before they spoke).
       */
      const awaitFloor = (sessionId: string, readyAt: number) =>
        Effect.gen(function* () {
          const giveUpAt = Math.max(readyAt, Date.now()) + cfg.floorWaitMs;
          while (true) {
            let held = false;
            if (cfg.yieldMs > 0) {
              for (const [id, f] of floor.talking(sessionId)) {
                if (!floor.holdsFloor(sessionId, id)) continue;
                if (f.voicedMs >= cfg.yieldMs) return Option.some(f.name);
                if (f.voicedMs >= 200) held = true;
              }
            }
            const now = Date.now();
            if (!held && now >= readyAt) return Option.none<string>();
            // No gap for a while: speak anyway rather than lose the words.
            if (now >= giveUpAt) return Option.none<string>();
            yield* Effect.sleep('50 millis');
          }
        });

      const play = (sessionId: string, text: string, audio: Uint8Array) =>
        output.play(sessionId, audio).pipe(
          Effect.tap(() => Effect.annotateCurrentSpan({ [OI.output]: 'played' })),
          Effect.onInterrupt(() => Effect.annotateCurrentSpan({ [OI.output]: 'stopped early' })),
          Effect.withSpan('voice.play', {
            attributes: { ...kind('CHAIN'), [OI.input]: text, [OI.sessionId]: sessionId },
          }),
        );

      type Progress = { readonly spoken: string[]; yieldedTo?: string };

      const speak = (
        sessionId: string,
        deltas: Stream.Stream<string, UpstreamError>,
        options: SayOptions | undefined,
        progress: Progress,
      ) =>
        Effect.suspend(() => {
          const readyAt = Date.now() + (options?.waitMs ?? 0);
          let finished = false;
          const clips = sentences(deltas).pipe(
            Stream.map(speakable),
            Stream.filter(hasWords),
            Stream.mapEffect(
              (s) => {
                const began = Date.now();
                return tts.synthesize(s, options).pipe(
                  Effect.onExit((exit) =>
                    Effect.sync(() =>
                      activity.emit({
                        type: 'speech',
                        t: Date.now(),
                        kind: 'tts',
                        ms: Date.now() - began,
                        ok: exit._tag === 'Success',
                      }),
                    ),
                  ),
                  Effect.map((audio) => [s, audio] as const),
                );
              },
              { concurrency: 2 },
            ),
          );
          return Stream.runForEach(clips, ([text, audio]) =>
            Effect.gen(function* () {
              if (progress.spoken.length === 0) {
                const taker = yield* awaitFloor(sessionId, readyAt);
                if (Option.isSome(taker)) return yield* new FloorTaken({ by: taker.value });
              }
              progress.spoken.push(text);
              floor.setSaying(sessionId, text);
              floor.noteSaid(sessionId, text);
              activity.emit({ type: 'speaking', t: Date.now(), sessionId, text });
              yield* play(sessionId, text, audio);
            }),
          ).pipe(
            Effect.andThen(Effect.sync(() => void (finished = true))),
            Effect.ensuring(
              Effect.suspend(() => {
                floor.setSaying(sessionId, undefined);
                if (!progress.spoken.length) return Effect.void;
                return inbox
                  .append(sessionId, {
                    type: 'said',
                    t: Date.now(),
                    text: progress.spoken.join(' '),
                    ...(finished ? {} : { interrupted: true as const }),
                  })
                  .pipe(Effect.ignore);
              }),
            ),
            Effect.catchTag('FloorTaken', (e) =>
              Effect.sync(() => void (progress.yieldedTo = e.by)),
            ),
          );
        }).pipe(
          Effect.withSpan('say', { attributes: { ...kind('CHAIN'), [OI.sessionId]: sessionId } }),
          Effect.withTracer(tracer),
        );

      const turn = (sessionId: string) => {
        let lock = turns.get(sessionId);
        if (!lock) turns.set(sessionId, (lock = Semaphore.makeUnsafe(1)));
        return lock;
      };

      const stop = (sessionId: string) =>
        FiberMap.remove(speaking, sessionId).pipe(Effect.andThen(output.stop(sessionId)));

      return Speaker.of({
        say: (sessionId, text, options) =>
          Effect.suspend(() => {
            const progress: Progress = { spoken: [] };
            const deltas = typeof text === 'string' ? Stream.make(text) : text;
            return turn(sessionId)
              .withPermit(
                // Runs in a fiber the speaker owns, so `stop` can cut it off from anywhere.
                Effect.acquireUseRelease(
                  FiberMap.run(speaking, sessionId)(speak(sessionId, deltas, options, progress)),
                  (fiber) => Fiber.await(fiber),
                  (fiber) => Fiber.interrupt(fiber),
                ),
              )
              .pipe(
                Effect.flatMap((exit) => {
                  const result = (interrupted: boolean): SayResult => ({
                    spoken: progress.spoken.join(' '),
                    interrupted,
                    ...(progress.yieldedTo === undefined ? {} : { yieldedTo: progress.yieldedTo }),
                  });
                  if (Exit.isSuccess(exit)) return Effect.succeed(result(false));
                  if (Cause.hasInterruptsOnly(exit.cause)) return Effect.succeed(result(true));
                  return Effect.failCause(exit.cause);
                }),
              );
          }),
        stop,
        isSpeaking: (sessionId) => floor.saying(sessionId) !== undefined,
        saying: (sessionId) => floor.saying(sessionId),
        close: (sessionId) =>
          stop(sessionId).pipe(Effect.andThen(Effect.sync(() => void turns.delete(sessionId)))),
      });
    }),
  );
}
