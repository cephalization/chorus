import { Cause, Effect, Layer, Schedule } from 'effect';
import { SpeechToText } from './stt.ts';
import { TextToSpeech } from './tts.ts';

/**
 * Boot self-check: synthesize a line and transcribe it back, proving both services are
 * reachable and agree on the audio format. Logs only; never blocks startup.
 */
export const SpeechSelfCheck = Layer.effectDiscard(
  Effect.gen(function* () {
    const tts = yield* TextToSpeech;
    const stt = yield* SpeechToText;
    yield* Effect.forkScoped(
      Effect.gen(function* () {
        const t0 = Date.now();
        const audio = yield* tts.synthesize('The speech pipeline is online.');
        const t1 = Date.now();
        const heard = yield* stt.transcribe(audio, 'audio/ogg');
        yield* Effect.logInfo('speech pipeline ok', {
          ttsMs: t1 - t0,
          sttMs: Date.now() - t1,
          roundTrip: heard,
        });
      }).pipe(
        Effect.retry({ times: 5, schedule: Schedule.exponential('2 seconds') }),
        Effect.catchCause((c) => Effect.logError('speech pipeline check failed', Cause.squash(c))),
        Effect.withTracerEnabled(false), // not a conversation: keep it out of traces
      ),
    );
  }),
);
