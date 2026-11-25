import { Config, Effect, Layer, Option, Redacted } from 'effect';
import { FetchHttpClient } from 'effect/http';
import { OtlpSerialization, OtlpTracer } from 'effect/observability';

/** OpenInference attribute names (what Phoenix renders as sessions, LLM calls, tokens, …). */
export const OI = {
  kind: 'openinference.span.kind',
  sessionId: 'session.id',
  userId: 'user.id',
  input: 'input.value',
  inputMime: 'input.mime_type',
  output: 'output.value',
  outputMime: 'output.mime_type',
  metadata: 'metadata',
  model: 'llm.model_name',
  provider: 'llm.provider',
  invocation: 'llm.invocation_parameters',
  promptTokens: 'llm.token_count.prompt',
  completionTokens: 'llm.token_count.completion',
  totalTokens: 'llm.token_count.total',
  toolName: 'tool.name',
} as const;

export type SpanKind = 'CHAIN' | 'LLM' | 'TOOL' | 'EVALUATOR' | 'AGENT' | 'RETRIEVER';
export const kind = (k: SpanKind) => ({ [OI.kind]: k });

/** Flatten chat messages into `llm.input_messages.{i}.message.{role,content}`. */
export const messageAttrs = (
  prefix: 'llm.input_messages' | 'llm.output_messages',
  messages: ReadonlyArray<{ readonly role: string; readonly content: string }>,
): Record<string, string> =>
  Object.fromEntries(
    messages.flatMap((m, i) => [
      [`${prefix}.${i}.message.role`, m.role],
      [`${prefix}.${i}.message.content`, m.content],
    ]),
  );

/**
 * Exports the agent's spans to Phoenix over OTLP/protobuf when PHOENIX_COLLECTOR_ENDPOINT is
 * set (Bearer PHOENIX_API_KEY when auth is on). Otherwise tracing stays local/no-op.
 * Provide this to the conversation layers only, so host internals don't clutter the project.
 */
export const PhoenixTracing = Layer.unwrap(
  Effect.gen(function* () {
    const endpoint = yield* Config.String('PHOENIX_COLLECTOR_ENDPOINT').pipe(Config.option);
    if (Option.isNone(endpoint)) return Layer.empty;
    const key = yield* Config.Redacted('PHOENIX_API_KEY').pipe(Config.option);
    const project = yield* Config.String('PHOENIX_PROJECT_NAME').pipe(Config.withDefault('chorus'));
    const release = yield* Config.String('RELEASE').pipe(Config.withDefault('local'));
    yield* Effect.logInfo('tracing to phoenix', { endpoint: endpoint.value, project });
    return OtlpTracer.layer({
      url: `${endpoint.value.replace(/\/+$/, '')}/v1/traces`,
      headers: Option.match(key, {
        onNone: () => ({}),
        onSome: (k) => ({ authorization: `Bearer ${Redacted.value(k)}` }),
      }),
      resource: {
        serviceName: 'chorus',
        serviceVersion: release.slice(0, 7),
        attributes: { 'openinference.project.name': project },
      },
      exportInterval: '2 seconds',
    }).pipe(Layer.provide(OtlpSerialization.layerProtobuf), Layer.provide(FetchHttpClient.layer));
  }),
);
