import { DiscordREST } from 'dfx';
import { Effect, Layer } from 'effect';
import { AutoJoin } from './autojoin.ts';
import { Commands } from './commands.ts';
import { BotConfig } from './config.ts';
import { DiscordLayer } from './discord.ts';
import { GuildState } from './guild-state.ts';
import { HealthServer } from './health.ts';
import { MessageRouter } from './messages.ts';
import { Playback } from './playback.ts';
import { Sessions } from './sessions.ts';
import { VoiceTransport } from './voice.ts';

export { AutoJoin } from './autojoin.ts';
export { commandDefinitions } from './commands.ts';
export { BotConfig, HOST, type BotConfigShape } from './config.ts';
export { GuildState } from './guild-state.ts';
export { Playback } from './playback.ts';
export { Sessions, VoiceLimits } from './sessions.ts';
export { VoiceTransport, type VoiceLink } from './voice.ts';

const Startup = Layer.effectDiscard(
  Effect.gen(function* () {
    const c = yield* BotConfig;
    yield* Effect.logInfo('discord host starting', {
      release: c.release,
      actions: c.actionsEnabled,
      capture: c.voiceCapture,
      autoConsent: c.autoConsent,
    });
  }),
);

/**
 * dfx's gateway retries forever on fatal close codes (e.g. 4004 bad token). Verify the token
 * over REST at boot so a bad deploy exits (and the platform's restart limit applies) instead.
 */
const TokenCheck = Layer.effectDiscard(
  Effect.gen(function* () {
    const rest = yield* DiscordREST;
    const me = yield* rest.getMyUser().pipe(
      Effect.timeout('15 seconds'),
      Effect.mapError((e) => new Error(`Discord token check failed: ${String(e)}`)),
      Effect.orDie,
    );
    yield* Effect.logInfo('token ok', { bot: me.username });
  }),
);

const Ready = Layer.effectDiscard(
  Effect.gen(function* () {
    const state = yield* GuildState;
    yield* Effect.forkScoped(
      Effect.flatMap(state.selfId, (id) => Effect.logInfo('gateway ready', { userId: id })),
    );
  }),
);

/**
 * Discord as a voice host. A host is two layers, so features can sit between them:
 *
 *   DiscordHost.output   provides VoiceOutput (playback into live sessions)
 *   DiscordHost.layer    consumes Hooks, runs the gateway, slash commands, and voice sessions
 *
 * Build order = reverse teardown order: voice sessions close before the voice transport and
 * gateway, so SIGTERM leaves calls cleanly.
 */
export const DiscordHost = {
  output: Playback.layer,
  layer: Layer.mergeAll(MessageRouter, Commands, HealthServer, Ready).pipe(
    Layer.provideMerge(AutoJoin.layer),
    Layer.provideMerge(Sessions.layer),
    Layer.provideMerge(VoiceTransport.layer),
    Layer.provideMerge(GuildState.layer),
    Layer.provideMerge(TokenCheck),
    Layer.provideMerge(DiscordLayer),
    Layer.provideMerge(Startup),
    Layer.provideMerge(BotConfig.layer),
  ),
};
