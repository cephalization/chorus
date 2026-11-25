import { Config, Context, Effect, Layer, Option, Redacted } from 'effect';
import { bearer, fetchOk, UpstreamError } from './http.ts';
import { OI, kind } from './tracing.ts';

/** Per-utterance overrides; anything unset falls back to the layer's configuration. */
export type SpeechOptions = { readonly voice?: string | undefined };

/** Text → Ogg Opus speech. Default: any OpenAI-style /audio/speech (the bundled fiato service, or hosted). */
export class TextToSpeech extends Context.Service<
  TextToSpeech,
  {
    readonly synthesize: (
      text: string,
      options?: SpeechOptions,
    ) => Effect.Effect<Uint8Array, UpstreamError>;
  }
>()('@chorus/speech/TextToSpeech') {
  static readonly openAiCompatible = Layer.effect(
    TextToSpeech,
    Effect.gen(function* () {
      const base = yield* Config.String('TTS_URL').pipe(Config.withDefault('http://tts:8000/v1'));
      const key = yield* Config.Redacted('TTS_API_KEY').pipe(Config.option);
      const voice = yield* Config.String('TTS_VOICE').pipe(Config.withDefault('M1'));
      const model = yield* Config.String('TTS_MODEL').pipe(Config.withDefault('fiato'));
      const speed = yield* Config.Number('TTS_SPEED').pipe(Config.withDefault(1.15));
      return TextToSpeech.of({
        synthesize: (text, options) =>
          Effect.gen(function* () {
            const res = yield* fetchOk(
              'tts',
              `${base}/audio/speech`,
              {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  ...bearer(Option.getOrUndefined(Option.map(key, Redacted.value))),
                },
                body: JSON.stringify({
                  model,
                  voice: options?.voice ?? voice,
                  input: text,
                  speed,
                  response_format: 'opus',
                }),
              },
              20_000,
            );
            return new Uint8Array(
              yield* Effect.tryPromise({
                try: () => res.arrayBuffer(),
                catch: (e) => new UpstreamError({ service: 'tts', reason: String(e) }),
              }),
            );
          }).pipe(
            Effect.tap((audio) =>
              Effect.annotateCurrentSpan({ [OI.output]: `${audio.byteLength} bytes ogg/opus` }),
            ),
            Effect.withSpan('tts', {
              attributes: {
                ...kind('CHAIN'),
                [OI.input]: text,
                [OI.metadata]: JSON.stringify({
                  model,
                  voice: options?.voice ?? voice,
                  speed,
                }),
              },
            }),
          ),
      });
    }),
  );
}
