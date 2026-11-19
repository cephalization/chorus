import { NodeHttpClient, NodeRuntime } from '@effect/platform-node';
import { DiscordConfig, DiscordREST, DiscordRESTMemoryLive } from 'dfx';
import { Config, Effect, Layer } from 'effect';
import { commandDefinitions } from './commands.ts';

const program = Effect.gen(function* () {
  const appId = yield* Config.String('DISCORD_APPLICATION_ID');
  const guildId = yield* Config.String('DISCORD_GUILD_ID');
  const rest = yield* DiscordREST;
  const res = yield* rest.bulkSetGuildApplicationCommands(appId, guildId, commandDefinitions);
  yield* Effect.logInfo(`registered ${res?.length ?? 0} commands to guild ${guildId}`);
});

const RestLive = DiscordRESTMemoryLive.pipe(
  Layer.provide([
    DiscordConfig.layerConfig({ token: Config.Redacted('DISCORD_TOKEN') }),
    NodeHttpClient.layerUndici,
  ]),
);

NodeRuntime.runMain(program.pipe(Effect.provide(RestLive)));
