import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { AnthropicClient, AnthropicLanguageModel, AnthropicTool } from '@effect/ai-anthropic';
import { OpenAiClient, OpenAiLanguageModel, OpenAiTool } from '@effect/ai-openai';
import {
  OpenAiClient as CompatClient,
  OpenAiLanguageModel as CompatLanguageModel,
} from '@effect/ai-openai-compat';
import { OpenRouterClient, OpenRouterLanguageModel } from '@effect/ai-openrouter';
import { TypeSafeClient, TypeSafeDecisionModel } from '@effect/ai-typesafe';
import { Activity } from '@chorus/core';
import {
  EFFORTS,
  PROVIDER_IDS,
  ROLES,
  type AgentRole,
  type Effort,
  type ModelCatalog,
  type ModelChoice,
  type ModelSettings,
  type ProviderId,
} from '@chorus/core/models';
import { Config, Context, Data, Effect, Layer, Option, Redacted } from 'effect';
import { LanguageModel, type Tool } from 'effect/ai';
import { FetchHttpClient } from 'effect/http';
import { Classifier } from './classifier.ts';

/**
 * Which model each agent runs on, and the providers it can be chosen from.
 *
 *   anthropic     Claude through the Anthropic API            ANTHROPIC_API_KEY
 *   claude        Claude through a Claude subscription        CLAUDE_CODE_OAUTH_TOKEN
 *   openai        OpenAI's Responses API                      OPENAI_API_KEY
 *   openrouter    OpenRouter                                  OPENROUTER_API_KEY
 *   google        Gemini, through its OpenAI-style endpoint   GOOGLE_API_KEY or GEMINI_API_KEY
 *   compatible    any OpenAI-compatible chat endpoint         LLM_API_KEY, LLM_BASE_URL
 *
 * A provider is available when its key is in the environment. Keys are never stored or shown:
 * the choice of provider and model is the only thing that changes at run time, and it is kept
 * in `CHORUS_HOME/settings/models.json`.
 */
export {
  EFFORTS,
  PROVIDER_IDS,
  ROLES,
  type AgentRole,
  type Effort,
  type ModelCatalog,
  type ModelChoice,
  type ModelSettings,
  type ProviderId,
  type ProviderInfo,
} from '@chorus/core/models';

export class ModelSettingsError extends Data.TaggedError('ModelSettingsError')<{
  reason: string;
}> {}

/**
 * What an agent's turn runs on. `key` changes whenever the provider, model or options do: an
 * agent that sees a new key starts its messages over, because one provider's message history
 * is not another's.
 */
export type Engine =
  | {
      readonly kind: 'model';
      readonly key: string;
      readonly label: string;
      readonly model: LanguageModel.LanguageModel;
      /** Tools the provider runs itself, sent with every request. */
      readonly nativeTools: ReadonlyArray<Tool.AnyProviderDefined>;
    }
  | {
      /** Claude Code, driven through the Claude Agent SDK on a Claude subscription. */
      readonly kind: 'claude-code';
      readonly key: string;
      readonly label: string;
      readonly model: string;
      readonly webSearch: boolean;
      readonly effort?: Effort | undefined;
      readonly token: Redacted.Redacted<string>;
    }
  | {
      /** Codex, driven through the Codex SDK on a ChatGPT plan. */
      readonly kind: 'codex';
      readonly key: string;
      readonly label: string;
      readonly model: string;
      readonly webSearch: boolean;
      readonly effort?: Effort | undefined;
      /** CODEX_HOME: where the ChatGPT sign-in is kept. */
      readonly home: string;
    };

const CLAUDE_MODELS = [
  'claude-sonnet-5-5',
  'claude-haiku-5-5',
  'claude-opus-5-5',
  'claude-fable-5-2',
];
/** What Codex offers a ChatGPT plan (the Codex models page, November 2026). */
const CHATGPT_MODELS = [
  'gpt-6.2-sol',
  'gpt-6.2-astra',
  'gpt-6.1-sol',
  'gpt-6.1-terra',
  'gpt-6-astra',
  'gpt-6-luna',
];
const GOOGLE_MODELS = ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon'];

const secret = (name: string) => Config.Redacted(name).pipe(Config.option);

const environment = Config.all({
  anthropic: secret('ANTHROPIC_API_KEY'),
  anthropicUrl: Config.String('ANTHROPIC_BASE_URL').pipe(Config.option),
  claude: secret('CLAUDE_CODE_OAUTH_TOKEN'),
  // The ChatGPT sign-in is a file Codex keeps and refreshes, not a key: `auth.json` in this
  // directory. CODEX_AUTH_JSON is that file's contents, written there once if it is missing.
  codexHome: Config.String('CODEX_HOME').pipe(Config.withDefault(join(homedir(), '.codex'))),
  codexAuth: secret('CODEX_AUTH_JSON'),
  openai: secret('OPENAI_API_KEY'),
  openaiUrl: Config.String('OPENAI_BASE_URL').pipe(Config.withDefault('https://api.openai.com/v1')),
  openrouter: secret('OPENROUTER_API_KEY'),
  google: secret('GOOGLE_API_KEY').pipe(
    Config.map(Option.getOrUndefined),
    Config.orElse(() => Config.succeed(undefined)),
  ),
  gemini: secret('GEMINI_API_KEY'),
  compatible: secret('LLM_API_KEY').pipe(
    Config.map(Option.getOrUndefined),
    Config.orElse(() => Config.succeed(undefined)),
  ),
  fireworks: secret('FIREWORKS_API_KEY'),
  compatibleUrl: Config.String('LLM_BASE_URL').pipe(
    Config.withDefault('https://api.fireworks.ai/inference/v1'),
  ),
  compatibleModel: Config.String('LLM_MODEL').pipe(
    Config.withDefault('accounts/fireworks/models/deepseek-v4p1-flash'),
  ),
  // Reasoning models think silently first; in a live room the first word matters more.
  compatibleReasoning: Config.String('LLM_REASONING_EFFORT').pipe(Config.withDefault('none')),
  speaker: Config.String('SPEAKER_MODEL').pipe(Config.option),
  worker: Config.String('WORKER_MODEL').pipe(Config.option),
  pages: Config.String('PAGES_MODEL').pipe(Config.option),
  home: Config.String('CHORUS_HOME').pipe(Config.withDefault('.chorus')),
});

type Environment = Config.Success<typeof environment>;

const keyOf = (env: Environment, id: ProviderId): Redacted.Redacted<string> | undefined => {
  switch (id) {
    case 'anthropic':
      return Option.getOrUndefined(env.anthropic);
    case 'claude':
      return Option.getOrUndefined(env.claude);
    case 'chatgpt':
      // Signed in when Codex's own credentials file is there.
      return existsSync(join(env.codexHome, 'auth.json')) ? Redacted.make('auth.json') : undefined;
    case 'openai':
      return Option.getOrUndefined(env.openai);
    case 'openrouter':
      return Option.getOrUndefined(env.openrouter);
    case 'google':
      return env.google ?? Option.getOrUndefined(env.gemini);
    case 'compatible':
      return env.compatible ?? Option.getOrUndefined(env.fireworks);
  }
};

const DESCRIPTIONS: Record<
  ProviderId,
  { name: string; env: string; webSearch: boolean; note?: string }
> = {
  anthropic: { name: 'Anthropic API', env: 'ANTHROPIC_API_KEY', webSearch: true },
  claude: {
    name: 'Claude subscription',
    env: 'CLAUDE_CODE_OAUTH_TOKEN',
    webSearch: true,
    note: 'Runs Claude Code through the Claude Agent SDK on the plan of whoever made the token (claude setup-token).',
  },
  chatgpt: {
    name: 'ChatGPT subscription',
    env: 'a Codex sign-in (codex login)',
    webSearch: true,
    note: 'Runs Codex through the Codex SDK on the ChatGPT plan that is signed in. Replies start a little later than on other providers: Codex does not stream what the agent is about to say.',
  },
  openai: { name: 'OpenAI API', env: 'OPENAI_API_KEY', webSearch: true },
  openrouter: { name: 'OpenRouter', env: 'OPENROUTER_API_KEY', webSearch: false },
  google: { name: 'Google Gemini', env: 'GOOGLE_API_KEY', webSearch: false },
  compatible: { name: 'OpenAI-compatible endpoint', env: 'LLM_API_KEY', webSearch: false },
};

/** `provider/model`, split at the first slash only: model ids contain slashes too. */
export const parseModel = (text: string): { provider: ProviderId; model: string } | undefined => {
  const at = text.indexOf('/');
  if (at <= 0) return undefined;
  const provider = text.slice(0, at) as ProviderId;
  const model = text.slice(at + 1).trim();
  return PROVIDER_IDS.includes(provider) && model ? { provider, model } : undefined;
};

export const formatModel = (choice: ModelChoice) => `${choice.provider}/${choice.model}`;

/** Only current models are offered: the Claude 5 family and OpenAI's 6 series. */
const OPENAI_CURRENT = /^gpt-6/;
const NOT_CHAT = /audio|realtime|transcribe|tts|image|embedding|moderation|search/;

const listModels = async (
  url: string,
  headers: Record<string, string>,
): Promise<ReadonlyArray<string>> => {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(5_000) });
  if (!res.ok) return [];
  const body = (await res.json()) as { data?: ReadonlyArray<{ id?: unknown }> };
  return (body.data ?? []).flatMap((m) => (typeof m.id === 'string' ? [m.id] : []));
};

/** Reads and changes which model each agent runs on. */
export class AgentModels extends Context.Service<
  AgentModels,
  {
    /** What a role's next turn runs on. */
    readonly engine: (role: AgentRole) => Effect.Effect<Engine>;
    readonly settings: () => ModelSettings;
    /** Providers, the models they offer, and the current choice. */
    readonly catalog: Effect.Effect<ModelCatalog>;
    /** Change one or both roles. Applies from each agent's next turn. */
    readonly set: (
      next: Partial<Record<AgentRole, unknown>>,
    ) => Effect.Effect<ModelSettings, ModelSettingsError>;
  }
>()('@chorus/agent/AgentModels') {
  /** One fixed `LanguageModel` for both agents, taken from the context. For tests and demos. */
  static readonly fromLanguageModel = Layer.effect(
    AgentModels,
    Effect.gen(function* () {
      const model = yield* LanguageModel.LanguageModel;
      const choice: ModelChoice = { provider: 'compatible', model: 'fixed', webSearch: false };
      const settings = { speaker: choice, worker: choice, pages: choice };
      const engine: Engine = {
        kind: 'model',
        key: 'fixed',
        label: 'fixed',
        model,
        nativeTools: [],
      };
      return AgentModels.of({
        engine: () => Effect.succeed(engine),
        settings: () => settings,
        catalog: Effect.succeed({ providers: [], settings }),
        set: () => Effect.fail(new ModelSettingsError({ reason: 'the model is fixed' })),
      });
    }),
  );

  /** Providers from the environment, the choice from `CHORUS_HOME/settings/models.json`. */
  static readonly layer = Layer.effect(
    AgentModels,
    Effect.gen(function* () {
      const env = yield* environment;
      const activity = yield* Activity;
      const scope = yield* Effect.scope;
      const file = join(resolve(env.home), 'settings', 'models.json');
      // The sign-in file handed over in the environment is put where Codex looks, once.
      const authFile = join(env.codexHome, 'auth.json');
      const handed = Option.getOrUndefined(env.codexAuth);
      if (handed && !existsSync(authFile)) {
        yield* Effect.sync(() => {
          mkdirSync(env.codexHome, { recursive: true });
          writeFileSync(authFile, Redacted.value(handed));
          chmodSync(authFile, 0o600);
        }).pipe(
          Effect.catchDefect((error) =>
            Effect.logWarning('could not write the Codex sign-in to CODEX_HOME', String(error)),
          ),
        );
      }
      /** Providers that can be used now. The ChatGPT sign-in can appear while running. */
      const configured = {
        includes: (id: ProviderId) => keyOf(env, id) !== undefined,
        first: () => PROVIDER_IDS.find((id) => keyOf(env, id) !== undefined),
      };

      const defaultModel = (provider: ProviderId, role: AgentRole) => {
        switch (provider) {
          case 'anthropic':
          case 'claude':
            // The speaker's first word is what people wait for; the worker can take longer.
            return role !== 'worker' ? 'claude-haiku-5-5' : 'claude-sonnet-5-5';
          case 'chatgpt':
            // Terra is described as the fast one, Sol as the everyday one.
            return role !== 'worker' ? 'gpt-6.1-terra' : 'gpt-6.2-sol';
          case 'openai':
            return role !== 'worker' ? 'gpt-6-mini' : 'gpt-6';
          case 'openrouter':
            return role !== 'worker' ? 'anthropic/claude-haiku-5.5' : 'anthropic/claude-sonnet-5.5';
          case 'google':
            return 'gemini-4-hydrogen';
          case 'compatible':
            return env.compatibleModel;
        }
      };

      const choiceFor = (provider: ProviderId, model: string, role: AgentRole): ModelChoice => ({
        provider,
        model,
        // The page writer is given everything it needs: it looks nothing up.
        webSearch: role !== 'pages' && DESCRIPTIONS[provider].webSearch,
        // OpenAI's models reason before answering unless told otherwise.
        ...((provider === 'openai' || provider === 'chatgpt') && role === 'speaker'
          ? { effort: 'low' as const }
          : {}),
      });

      /** A stored or submitted choice, kept only if it names an available provider and a model. */
      const valid = (value: unknown, role: AgentRole): ModelChoice | string => {
        if (typeof value !== 'object' || value === null) return `${role}: not a model choice`;
        const v = value as Record<string, unknown>;
        const provider = v.provider as ProviderId;
        if (!PROVIDER_IDS.includes(provider)) return `${role}: unknown provider`;
        if (!configured.includes(provider)) {
          return `${role}: ${DESCRIPTIONS[provider].name} is not set up (needs ${DESCRIPTIONS[provider].env})`;
        }
        const model = typeof v.model === 'string' ? v.model.trim().slice(0, 200) : '';
        if (!model) return `${role}: no model id`;
        const effort = EFFORTS.includes(v.effort as Effort) ? (v.effort as Effort) : undefined;
        return {
          provider,
          model,
          webSearch: DESCRIPTIONS[provider].webSearch && v.webSearch !== false,
          ...(effort ? { effort } : {}),
        };
      };

      const initial = (role: AgentRole, stored: unknown): ModelChoice => {
        const kept = valid(stored, role);
        if (typeof kept !== 'string') return kept;
        const named = Option.getOrUndefined(env[role]);
        const parsed = named ? parseModel(named) : undefined;
        if (parsed && configured.includes(parsed.provider)) {
          return choiceFor(parsed.provider, parsed.model, role);
        }
        const provider = configured.first() ?? 'compatible';
        return choiceFor(provider, defaultModel(provider, role), role);
      };

      const stored = yield* Effect.promise(() =>
        readFile(file, 'utf8').then(
          (text) => JSON.parse(text) as Partial<Record<AgentRole, unknown>>,
          () => ({}) as Partial<Record<AgentRole, unknown>>,
        ),
      );
      let settings: ModelSettings = {
        speaker: initial('speaker', stored.speaker),
        worker: initial('worker', stored.worker),
        // A page is wanted quickly: unless one is chosen, the page writer runs on what the
        // speaker runs on.
        pages: initial('pages', stored.pages ?? stored.speaker),
      };

      const announce = () =>
        activity.emit({
          type: 'models',
          t: Date.now(),
          speaker: formatModel(settings.speaker),
          worker: formatModel(settings.worker),
        });
      announce();

      /** A provider's `LanguageModel`, built once per model and option set and kept. */
      const built = new Map<string, LanguageModel.LanguageModel>();
      const build = (key: string, layer: Layer.Layer<LanguageModel.LanguageModel>) =>
        Effect.suspend(() => {
          const have = built.get(key);
          if (have) return Effect.succeed(have);
          return Layer.buildWithScope(layer, scope).pipe(
            Effect.map((context) => {
              const model = Context.get(context, LanguageModel.LanguageModel);
              built.set(key, model);
              return model;
            }),
          );
        });

      const engine = (role: AgentRole): Effect.Effect<Engine> =>
        Effect.suspend(() => {
          const choice = settings[role];
          const key = JSON.stringify([role, choice]);
          const label = formatModel(choice);
          const apiKey = keyOf(env, choice.provider)!;
          const speaker = role === 'speaker';
          switch (choice.provider) {
            case 'claude':
              return Effect.succeed<Engine>({
                kind: 'claude-code',
                key,
                label,
                model: choice.model,
                webSearch: choice.webSearch,
                effort: choice.effort,
                token: apiKey,
              });
            case 'chatgpt':
              return Effect.succeed<Engine>({
                kind: 'codex',
                key,
                label,
                model: choice.model,
                webSearch: choice.webSearch,
                effort: choice.effort,
                home: env.codexHome,
              });
            case 'anthropic': {
              const layer = AnthropicLanguageModel.layer({
                model: choice.model,
                config: {
                  max_tokens: speaker ? 4_096 : 16_000,
                  ...(choice.effort ? { output_config: { effort: choice.effort } } : {}),
                },
              }).pipe(
                Layer.provide(
                  AnthropicClient.layer({
                    apiKey,
                    ...(Option.isSome(env.anthropicUrl) ? { apiUrl: env.anthropicUrl.value } : {}),
                  }),
                ),
                Layer.provide(FetchHttpClient.layer),
              );
              return Effect.map(build(key, layer), (model): Engine => ({
                kind: 'model',
                key,
                label,
                model,
                nativeTools: choice.webSearch
                  ? [AnthropicTool.WebSearch_20250305({ maxUses: speaker ? 2 : 8 })]
                  : [],
              }));
            }
            case 'openai': {
              const layer = OpenAiLanguageModel.layer({
                model: choice.model,
                config: {
                  store: false,
                  ...(choice.effort ? { reasoning: { effort: choice.effort } } : {}),
                },
              }).pipe(
                Layer.provide(OpenAiClient.layer({ apiKey, apiUrl: env.openaiUrl })),
                Layer.provide(FetchHttpClient.layer),
              );
              return Effect.map(build(key, layer), (model): Engine => ({
                kind: 'model',
                key,
                label,
                model,
                nativeTools: choice.webSearch
                  ? [OpenAiTool.WebSearch({ search_context_size: speaker ? 'low' : 'medium' })]
                  : [],
              }));
            }
            case 'openrouter': {
              const layer = OpenRouterLanguageModel.layer({ model: choice.model }).pipe(
                Layer.provide(OpenRouterClient.layer({ apiKey })),
                Layer.provide(FetchHttpClient.layer),
              );
              return Effect.map(build(key, layer), (model): Engine => ({
                kind: 'model',
                key,
                label,
                model,
                nativeTools: [],
              }));
            }
            case 'google':
            case 'compatible': {
              const google = choice.provider === 'google';
              const reasoning = choice.effort ?? (google ? '' : env.compatibleReasoning);
              const layer = CompatLanguageModel.layer({
                model: choice.model,
                config: reasoning ? { reasoning_effort: reasoning } : {},
              }).pipe(
                Layer.provide(
                  CompatClient.layer({
                    apiKey,
                    apiUrl: google
                      ? 'https://generativelanguage.googleapis.com/v1beta/openai'
                      : env.compatibleUrl,
                  }),
                ),
                Layer.provide(FetchHttpClient.layer),
              );
              return Effect.map(build(key, layer), (model): Engine => ({
                kind: 'model',
                key,
                label,
                model,
                nativeTools: [],
              }));
            }
          }
        });

      /** Model ids a provider's own API lists, fetched once and kept; empty when it cannot be asked. */
      const listed = new Map<ProviderId, Promise<ReadonlyArray<string>>>();
      const live = (id: ProviderId): Promise<ReadonlyArray<string>> => {
        const key = keyOf(env, id);
        if (!key) return Promise.resolve([]);
        let models = listed.get(id);
        if (!models) {
          const bearer = { authorization: `Bearer ${Redacted.value(key)}` };
          models = (
            id === 'openai'
              ? listModels(`${env.openaiUrl}/models`, bearer).then((ids) =>
                  ids.filter((m) => OPENAI_CURRENT.test(m) && !NOT_CHAT.test(m)).sort(),
                )
              : id === 'compatible'
                ? listModels(`${env.compatibleUrl}/models`, bearer)
                : Promise.resolve([])
          ).catch(() => []);
          listed.set(id, models);
          // A failed or empty listing is asked for again next time.
          void models.then((ids) => ids.length || listed.delete(id));
        }
        return models;
      };

      const offered = async (id: ProviderId): Promise<ReadonlyArray<string>> => {
        const base =
          id === 'anthropic' || id === 'claude'
            ? CLAUDE_MODELS
            : id === 'chatgpt'
              ? CHATGPT_MODELS
              : id === 'google'
                ? GOOGLE_MODELS
                : id === 'compatible'
                  ? [env.compatibleModel]
                  : [];
        const current = ROLES.flatMap((role) =>
          settings[role].provider === id ? [settings[role].model] : [],
        );
        return [...new Set([...base, ...(await live(id)), ...current])];
      };

      return AgentModels.of({
        engine,
        settings: () => settings,
        catalog: Effect.promise(async () => ({
          providers: await Promise.all(
            PROVIDER_IDS.map(async (id) => ({
              id,
              ...DESCRIPTIONS[id],
              configured: configured.includes(id),
              models: await offered(id),
            })),
          ),
          settings,
        })),
        set: (next) =>
          Effect.gen(function* () {
            const merged = { ...settings };
            for (const role of ROLES) {
              if (next[role] === undefined) continue;
              const choice = valid(next[role], role);
              if (typeof choice === 'string') {
                return yield* new ModelSettingsError({ reason: choice });
              }
              merged[role] = choice;
            }
            settings = merged;
            yield* Effect.promise(() =>
              mkdir(dirname(file), { recursive: true })
                .then(() => writeFile(file, `${JSON.stringify(settings, null, 2)}\n`))
                .catch(() => {}),
            );
            announce();
            yield* Effect.logInfo('models changed', {
              speaker: formatModel(settings.speaker),
              worker: formatModel(settings.worker),
            });
            return settings;
          }),
      });
    }),
  );
}

/** Whether any model provider's key is in the environment: without one, no agents run. */
export const anyProviderConfigured = Effect.gen(function* () {
  const env = yield* environment;
  return PROVIDER_IDS.some((id) => keyOf(env, id) !== undefined);
});

/** The classifier uses Jev (TypeSafe) when TYPESAFE_API_KEY is set, and heuristics otherwise. */
export const ClassifierLive = Layer.unwrap(
  Effect.gen(function* () {
    const key = yield* Config.Redacted('TYPESAFE_API_KEY').pipe(Config.option);
    if (Option.isNone(key)) {
      yield* Effect.logWarning('TYPESAFE_API_KEY is not set: the classifier uses heuristics');
      return Classifier.heuristic;
    }
    const model = yield* Config.String('CLASSIFIER_MODEL').pipe(Config.withDefault('jev-latest'));
    return Classifier.decisionModel.pipe(
      Layer.provide(TypeSafeDecisionModel.layer({ model })),
      Layer.provide(TypeSafeClient.layerConfig()),
      Layer.provide(FetchHttpClient.layer),
    );
  }),
);
