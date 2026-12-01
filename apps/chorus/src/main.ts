import {
  AgentModels,
  AgentRuntime,
  ClassifierLive,
  Sandbox,
  WorkerEnvironment,
  anyProviderConfigured,
} from '@chorus/agent';
import { ConversationsLive, Inbox, InboxFeed, publishing, spokenLine } from '@chorus/conversations';
import { DiscordHost, discordCounters } from '@chorus/host-discord';
import { WebHost } from '@chorus/host-web';
import { Ops } from '@chorus/ops';
import { ApiRoutes } from '@chorus/core';
import { PhoenixTracing, SpeechSelfCheck, SpeechToText, TextToSpeech } from '@chorus/speech';
import { Config, Effect, Layer, Option, Stream } from 'effect';

/**
 * The whole deployment is this file: pick a layer for each seam.
 *
 *   host      where the conversations happen        WebHost, and DiscordHost with a token
 *   speech    speech to text, text to speech        any OpenAI-compatible STT / TTS
 *   inbox     where transcripts land for the agents JSONL files under CHORUS_HOME
 *   sandbox   the workspace the agents share        just-bash over CHORUS_HOME
 *   worker    where the worker runs real tools      the sandbox service (SANDBOX_URL)
 *   web       how the agents look things up         guarded page fetch; their provider's search
 *   classifier decides which lines start a turn     TypeSafe Jev (heuristics without a key)
 *   model     the agents' language models           chosen in the console from the providers with a key
 *   ops       what you can watch                    recorded to Postgres for the console
 *   secrets   credentials people add               encrypted in Postgres, given to one command at a time
 */
const Speech = Layer.mergeAll(SpeechToText.openAiCompatible, TextToSpeech.openAiCompatible);

/** Agents run when a model provider's key is configured; without one the stack listens and records. */
const Agents = Layer.unwrap(
  Effect.gen(function* () {
    if (!(yield* anyProviderConfigured)) {
      yield* Effect.logWarning(
        'no model provider is configured (ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN, OPENAI_API_KEY, …): listening and recording only, no agents',
      );
      return Layer.empty;
    }
    return AgentRuntime.pipe(
      Layer.provide([WorkerEnvironment, ClassifierLive, AgentModels.layer]),
      Layer.provide(Sandbox.justBash),
    );
  }),
);

const Conversations = Layer.mergeAll(Agents, SpeechSelfCheck).pipe(
  Layer.provideMerge(ConversationsLive),
  Layer.provide([Speech, publishing(Inbox.files), PhoenixTracing]),
);

const Operations = Ops.server({ counters: () => discordCounters });

/** What is said in each web session, sent to its room's sockets for clients without the sync. */
const WebTranscript = Layer.unwrap(
  Effect.gen(function* () {
    const feed = yield* InboxFeed;
    const agentName = yield* Config.String('AGENT_NAME').pipe(Config.withDefault('Coral'));
    return WebHost.transcript(
      Stream.fromPubSub(feed).pipe(
        Stream.map(({ conversationId, event }) => spokenLine(conversationId, event, agentName)),
        Stream.filter((line) => line !== undefined),
      ),
    );
  }),
);

/** Browser sessions only. */
const Web = Layer.mergeAll(WebHost.layer, WebTranscript, Operations).pipe(
  Layer.provideMerge(Conversations),
  Layer.provideMerge(WebHost.output),
);

/**
 * Browser sessions and Discord. Each session's speech goes to the host that owns it: web
 * sessions first, the rest to Discord.
 */
const WebAndDiscord = Layer.mergeAll(
  DiscordHost.layer,
  WebHost.layer,
  WebTranscript,
  Operations,
).pipe(
  Layer.provideMerge(Conversations),
  Layer.provideMerge(WebHost.output.pipe(Layer.provideMerge(DiscordHost.output))),
);

/** Discord is a host when its token is set. */
export const app = Layer.unwrap(
  Effect.gen(function* () {
    const token = yield* Config.Redacted('DISCORD_TOKEN').pipe(Config.option);
    if (Option.isSome(token)) return WebAndDiscord;
    yield* Effect.logInfo('DISCORD_TOKEN is not set: browser sessions only');
    return Web;
  }),
).pipe(Layer.provide([InboxFeed.layer, Ops.activity, Ops.secrets, Ops.executor, ApiRoutes.layer]));
