import { Config, Context, Effect, Layer, Option, Redacted } from 'effect';
import { bearer, fetchOk, UpstreamError } from './http.ts';
import { OI, kind } from './tracing.ts';

/** Speech → text. Default: any OpenAI-compatible /audio/transcriptions (Parakeet, Whisper, …). */
export class SpeechToText extends Context.Service<
  SpeechToText,
  {
    readonly transcribe: (
      audio: Uint8Array,
      mime: 'audio/ogg',
    ) => Effect.Effect<string, UpstreamError>;
  }
>()('@chorus/speech/SpeechToText') {
  static readonly openAiCompatible = Layer.effect(
    SpeechToText,
    Effect.gen(function* () {
      const base = yield* Config.String('STT_URL').pipe(Config.withDefault('http://stt:5092/v1'));
      const key = yield* Config.Redacted('STT_API_KEY').pipe(Config.option);
      const model = yield* Config.String('STT_MODEL').pipe(Config.withDefault('parakeet'));
      return SpeechToText.of({
        transcribe: (audio, mime) =>
          Effect.gen(function* () {
            const form = new FormData();
            form.set(
              'file',
              new Blob([audio as Uint8Array<ArrayBuffer>], { type: mime }),
              'utterance.ogg',
            );
            form.set('model', model);
            form.set('response_format', 'json');
            const res = yield* fetchOk(
              'stt',
              `${base}/audio/transcriptions`,
              {
                method: 'POST',
                body: form,
                headers: bearer(Option.getOrUndefined(Option.map(key, Redacted.value))),
              },
              20_000,
            );
            const json =
              (yield* Effect.tryPromise({
                try: () => res.json() as Promise<{ text?: string }>,
                catch: (e) => new UpstreamError({ service: 'stt', reason: String(e) }),
              })) ?? {};
            const text = (json.text ?? '').trim();
            yield* Effect.annotateCurrentSpan({ [OI.output]: text });
            return text;
          }).pipe(
            Effect.withSpan('stt', {
              attributes: {
                ...kind('CHAIN'),
                [OI.inputMime]: mime,
                [OI.input]: `${audio.byteLength} bytes`,
                [OI.metadata]: JSON.stringify({ model, provider: base }),
              },
            }),
          ),
      });
    }),
  );
}
