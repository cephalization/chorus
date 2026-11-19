import { OpenAiClient, OpenAiLanguageModel } from '@effect/ai-openai-compat';
import { TypeSafeClient, TypeSafeDecisionModel } from '@effect/ai-typesafe';
import { Config, Effect, Layer, Option } from 'effect';
import { FetchHttpClient } from 'effect/http';
import { Gates } from './gates.ts';

/**
 * The agents' language model: any OpenAI-compatible chat endpoint, chosen by environment.
 * Provide a different `LanguageModel` layer (Anthropic, OpenRouter, Bedrock, …) to change
 * provider; nothing else depends on which one it is.
 */
export const LanguageModelLive = Layer.unwrap(
  Effect.gen(function* () {
    const model = yield* Config.String('LLM_MODEL').pipe(
      Config.withDefault('accounts/fireworks/models/deepseek-v4p1-flash'),
    );
    // Reasoning models think silently first; in a live room the first word matters more.
    const reasoning = yield* Config.String('LLM_REASONING_EFFORT').pipe(Config.withDefault('none'));
    return OpenAiLanguageModel.layer({
      model,
      config: reasoning ? { reasoning_effort: reasoning } : {},
    });
  }),
).pipe(
  Layer.provide(
    OpenAiClient.layerConfig({
      apiKey: Config.Redacted('LLM_API_KEY').pipe(
        Config.orElse(() => Config.Redacted('FIREWORKS_API_KEY')),
      ),
      apiUrl: Config.String('LLM_BASE_URL').pipe(
        Config.withDefault('https://api.fireworks.ai/inference/v1'),
      ),
    }),
  ),
  Layer.provide(FetchHttpClient.layer),
);

/** Jev (TypeSafe) answers the gates when TYPESAFE_API_KEY is set; otherwise heuristics do. */
export const GatesLive = Layer.unwrap(
  Effect.gen(function* () {
    const key = yield* Config.Redacted('TYPESAFE_API_KEY').pipe(Config.option);
    if (Option.isNone(key)) {
      yield* Effect.logWarning('TYPESAFE_API_KEY is not set: gates fall back to heuristics');
      return Gates.heuristic;
    }
    const model = yield* Config.String('GATE_MODEL').pipe(Config.withDefault('jev-latest'));
    return Gates.decisionModel.pipe(
      Layer.provide(TypeSafeDecisionModel.layer({ model })),
      Layer.provide(TypeSafeClient.layerConfig()),
      Layer.provide(FetchHttpClient.layer),
    );
  }),
);
