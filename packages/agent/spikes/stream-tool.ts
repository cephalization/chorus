// Spike: does a streamed model turn expose partial tool-call arguments early enough to speak them?
import { OpenAiClient, OpenAiLanguageModel } from '@effect/ai-openai-compat';
import { Config, Effect, Layer, Schema, Stream } from 'effect';
import { LanguageModel, Tool, Toolkit } from 'effect/ai';
import { FetchHttpClient } from 'effect/http';

const Respond = Tool.make('respond', {
  description: 'Say something aloud in a voice session. This is the only way anyone hears you.',
  parameters: Schema.Struct({ sessionId: Schema.String, text: Schema.String }),
  success: Schema.String,
});
const toolkit = Toolkit.make(Respond);

const model = process.env.SPIKE_MODEL ?? 'accounts/fireworks/models/deepseek-v4p1-flash';
const program = Effect.gen(function* () {
  const t0 = Date.now();
  const seen: Record<string, number> = {};
  let args = '';
  yield* LanguageModel.streamText({
    prompt: [
      {
        role: 'system',
        content:
          'You are a voice in a call. You can only speak by calling the respond tool. Session id: s1.',
      },
      { role: 'user', content: 'Sam: Coral, explain in three sentences why the sky is blue.' },
    ],
    toolkit,
    toolChoice: 'required',
    disableToolCallResolution: true,
  }).pipe(
    Stream.runForEach((part) =>
      Effect.sync(() => {
        seen[part.type] = (seen[part.type] ?? 0) + 1;
        const at = String(Date.now() - t0).padStart(5);
        if (part.type === 'tool-params-delta') {
          args += part.delta;
          if (seen[part.type]! <= 4 || seen[part.type]! % 10 === 0)
            console.log(at, 'delta', JSON.stringify(part.delta));
        } else if (part.type !== 'text-delta')
          console.log(
            at,
            part.type,
            part.type === 'tool-call' ? JSON.stringify(part.params).slice(0, 80) : '',
          );
      }),
    ),
  );
  console.log('total', Date.now() - t0, 'ms; parts', seen, '\nargs:', args.slice(0, 200));
});

Effect.runPromise(
  program.pipe(
    Effect.provide(
      OpenAiLanguageModel.layer({ model }).pipe(
        Layer.provide(
          OpenAiClient.layerConfig({
            apiKey: Config.Redacted('FIREWORKS_API_KEY'),
            apiUrl: Config.succeed('https://api.fireworks.ai/inference/v1'),
          }),
        ),
        Layer.provide(FetchHttpClient.layer),
      ),
    ),
  ),
).catch((e) => (console.error(String(e).slice(0, 3000)), process.exit(1)));
