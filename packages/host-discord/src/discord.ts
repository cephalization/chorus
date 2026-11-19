import { NodeHttpClient, NodeSocket } from '@effect/platform-node';
import { Discord, DiscordConfig } from 'dfx';
import { DiscordLive } from 'dfx/gateway';
import { Effect, Layer } from 'effect';
import { BotConfig } from './config.ts';

export const intents =
  Discord.GatewayIntentBits.Guilds |
  Discord.GatewayIntentBits.GuildMessages |
  Discord.GatewayIntentBits.GuildVoiceStates |
  Discord.GatewayIntentBits.MessageContent;

const DiscordConfigLive = Layer.effect(
  DiscordConfig.DiscordConfig,
  Effect.gen(function* () {
    const { token } = yield* BotConfig;
    return DiscordConfig.make({ token, gateway: { intents } });
  }),
);

/** dfx gateway + REST over Node's undici client and WebSocket. */
export const DiscordLayer = DiscordLive.pipe(
  Layer.provide([
    DiscordConfigLive,
    NodeHttpClient.layerUndici,
    NodeSocket.layerWebSocketConstructor,
  ]),
);
