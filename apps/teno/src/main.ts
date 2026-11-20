import {
  AgentRuntime,
  ClassifierLive,
  LanguageModelLive,
  Sandbox,
  WorkerEnvironment,
} from '@teno/agent';
import { ConversationsLive, Inbox, InboxFeed, publishing } from '@teno/conversations';
import { DiscordHost, discordCounters } from '@teno/host-discord';
import { WebHost } from '@teno/host-web';
import { Ops } from '@teno/ops';
import { PhoenixTracing, SpeechSelfCheck, SpeechToText, TextToSpeech } from '@teno/speech';
import { Config, Effect, Layer, Option } from 'effect';

/**
 * The whole deployment is this file: pick a layer for each seam.
 *
 *   host      where the conversations happen        DiscordHost and WebHost (or your own)
 *   speech    speech to text, text to speech        any OpenAI-compatible STT / TTS
 *   inbox     where transcripts land for the agents JSONL files under TENO_HOME
 *   sandbox   the workspace the agents share        just-bash over TENO_HOME
 *   worker    where the worker runs real tools      the sandbox service (SANDBOX_URL)
 *   web       how the worker looks things up        guarded page fetch; its provider's search
 *   classifier decides which lines start a turn     TypeSafe Jev (heuristics without a key)
 *   model     the agents' language model            any OpenAI-compatible chat endpoint
 *   ops       what you can watch                    recorded to Postgres for the console
 */
const Speech = Layer.mergeAll(SpeechToText.openAiCompatible, TextToSpeech.openAiCompatible);

/** Agents run when a model key is configured; without one the stack listens and records. */
const Agents = Layer.unwrap(
  Effect.gen(function* () {
    const key = yield* Config.Redacted('LLM_API_KEY').pipe(
      Config.orElse(() => Config.Redacted('FIREWORKS_API_KEY')),
      Config.option,
    );
    if (Option.isNone(key)) {
      yield* Effect.logWarning('LLM_API_KEY is not set: listening and recording only, no agents');
      return Layer.empty;
    }
    return AgentRuntime.pipe(
      Layer.provide([WorkerEnvironment, ClassifierLive, LanguageModelLive]),
      Layer.provide(Sandbox.justBash),
    );
  }),
);

const Conversations = Layer.mergeAll(Agents, SpeechSelfCheck).pipe(
  Layer.provideMerge(ConversationsLive),
  Layer.provide([Speech, publishing(Inbox.files), PhoenixTracing]),
);

/** Each session's speech goes to the host that owns it: web sessions first, the rest to Discord. */
const Output = WebHost.output.pipe(Layer.provideMerge(DiscordHost.output));

export const app = Layer.mergeAll(
  DiscordHost.layer,
  WebHost.layer,
  Ops.server({ counters: () => discordCounters }),
).pipe(
  Layer.provideMerge(Conversations),
  Layer.provideMerge(Output),
  Layer.provide([InboxFeed.layer, Ops.activity]),
);
