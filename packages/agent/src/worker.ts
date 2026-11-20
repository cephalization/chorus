import { Context, Layer } from 'effect';
import { LanguageModel, type Tool } from 'effect/ai';

/**
 * The model the background worker thinks with. Without this service the worker uses the shared
 * `LanguageModel`; provide it to run research on a provider with built-in tools:
 *
 *   const Research = Layer.mergeAll(
 *     WorkerModel.from(AnthropicLanguageModel.layer({ model: 'claude-sonnet-5-5' })),
 *     WorkerNativeTools.of([AnthropicTool.WebSearch_20250305({ maxUses: 5 })]),
 *   );
 */
export class WorkerModel extends Context.Service<WorkerModel, LanguageModel.LanguageModel>()(
  '@teno/agent/WorkerModel',
) {
  /** The worker's own model, from any `LanguageModel` layer. */
  static readonly from = <E, R>(model: Layer.Layer<LanguageModel.LanguageModel, E, R>) =>
    Layer.effect(WorkerModel, LanguageModel.LanguageModel).pipe(Layer.provide(model));
}

/**
 * Tools the worker's provider runs itself (web search, code execution, …), sent with every
 * worker request next to bash, web_fetch and handoff. Empty by default: an OpenAI-compatible
 * endpoint has none. They only work with the provider they come from, so set them together
 * with `WorkerModel`.
 */
export const WorkerNativeTools = Object.assign(
  Context.Reference<ReadonlyArray<Tool.AnyProviderDefined>>('@teno/agent/WorkerNativeTools', {
    defaultValue: () => [],
  }),
  {
    of: (tools: ReadonlyArray<Tool.AnyProviderDefined>) => Layer.succeed(WorkerNativeTools, tools),
  },
);
