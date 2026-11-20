import { DiscordREST } from 'dfx';
import { Effect, Layer } from 'effect';
import { AutoJoin } from './autojoin.ts';
import { Commands } from './commands.ts';
import { BotConfig } from './config.ts';
import { DiscordLayer, DiscordRestOnly } from './discord.ts';
import { GuildState } from './guild-state.ts';
import { HealthServer } from './health.ts';
import { MessageRouter } from './messages.ts';
import { Playback } from './playback.ts';
import { RegisterCommands } from './register.ts';
import { Sessions } from './sessions.ts';
import { VoiceTransport } from './voice.ts';

export { AutoJoin } from './autojoin.ts';
export { commandDefinitions } from './commands.ts';
export { BotConfig, HOST, type BotConfigShape } from './config.ts';
export { GuildState } from './guild-state.ts';
export { metrics as discordCounters } from './metrics.ts';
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
 *
 * This runs on its own REST client and finishes before the gateway layer is built. Gateway
 * events go through a PubSub, so a listener that subscribes after READY or GUILD_CREATE never
 * sees them: nothing slow may sit between starting the gateway and subscribing to it.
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
    // Identifying with an intent the application hasn't enabled closes the gateway with 4014,
    // which dfx also retries silently. Application flags: bits 18/19 = Message Content.
    const app = yield* rest.getMyApplication().pipe(
      Effect.timeout('15 seconds'),
      Effect.orElseSucceed(() => undefined),
    );
    if (app && ((app.flags ?? 0) & ((1 << 18) | (1 << 19))) === 0) {
      return yield* Effect.die(
        new Error(
          'The Message Content intent is off for this bot. Enable it in the Discord developer portal (Bot > Privileged Gateway Intents), then restart.',
        ),
      );
    }
  }),
).pipe(Layer.provide(DiscordRestOnly));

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
  layer: Layer.mergeAll(MessageRouter, Commands, RegisterCommands, HealthServer, Ready).pipe(
    Layer.provideMerge(AutoJoin.layer),
    Layer.provideMerge(Sessions.layer),
    Layer.provideMerge(VoiceTransport.layer),
    Layer.provideMerge(GuildState.layer),
    Layer.provideMerge(DiscordLayer),
    Layer.provideMerge(TokenCheck),
    Layer.provideMerge(Startup),
    Layer.provideMerge(BotConfig.layer),
  ),
};
