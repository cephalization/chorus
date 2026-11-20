import { AgentRuntime, GatesLive, LanguageModelLive, Sandbox } from '@teno/agent';
import { ConversationsLive, Inbox, InboxFeed, publishing } from '@teno/conversations';
import { DiscordHost, discordCounters } from '@teno/host-discord';
import { Ops } from '@teno/ops';
import { PhoenixTracing, SpeechSelfCheck, SpeechToText, TextToSpeech } from '@teno/speech';
import { Config, Effect, Layer, Option } from 'effect';

/**
 * The whole deployment is this file: pick a layer for each seam.
 *
 *   host      where the conversations happen        DiscordHost (or your own voice server)
 *   speech    ears and mouth                        any OpenAI-compatible STT / TTS
 *   inbox     where transcripts land for the agents JSONL files under TENO_HOME
 *   sandbox   the workspace the agents share        just-bash over TENO_HOME
 *   gates     cheap checks before waking an agent   TypeSafe Jev (heuristics without a key)
 *   model     what the agents think with            any OpenAI-compatible chat endpoint
 *   ops       what you can watch                    the operations API behind the console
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
    return AgentRuntime.pipe(Layer.provide([Sandbox.justBash, GatesLive, LanguageModelLive]));
  }),
);

const Conversations = Layer.mergeAll(Agents, SpeechSelfCheck).pipe(
  Layer.provideMerge(ConversationsLive),
  Layer.provide([Speech, publishing(Inbox.files), PhoenixTracing]),
);

export const app = Layer.mergeAll(
  DiscordHost.layer,
  Ops.server({ counters: () => discordCounters }),
).pipe(
  Layer.provideMerge(Conversations),
  Layer.provideMerge(DiscordHost.output),
  Layer.provide([InboxFeed.layer, Ops.activity]),
);
