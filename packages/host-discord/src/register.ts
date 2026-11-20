import { DiscordREST } from 'dfx';
import { DiscordGateway } from 'dfx/gateway';
import { Effect, Layer } from 'effect';
import { commandDefinitions } from './commands.ts';
import { BotConfig } from './config.ts';

/**
 * Registers the slash commands in every server the bot is in: once per server per process, as
 * the gateway announces it. That covers boot and being invited to a new server while running.
 * Guild commands show up immediately, and the bulk overwrite is idempotent.
 */
export const RegisterCommands = Layer.effectDiscard(
  Effect.gen(function* () {
    const gateway = yield* DiscordGateway;
    const rest = yield* DiscordREST;
    const config = yield* BotConfig;
    const applicationId = yield* Effect.cached(
      rest.getMyApplication().pipe(Effect.map((app) => app.id)),
    );
    const done = new Set<string>();

    yield* Effect.forkScoped(
      gateway.handleDispatch('GUILD_CREATE', (guild) =>
        Effect.gen(function* () {
          if (done.has(guild.id)) return;
          if (config.allowedGuildIds.size && !config.allowedGuildIds.has(guild.id)) return;
          const appId = yield* applicationId;
          const res = yield* rest.bulkSetGuildApplicationCommands(
            appId,
            guild.id,
            commandDefinitions,
          );
          done.add(guild.id);
          yield* Effect.logInfo('slash commands registered', {
            guildId: guild.id,
            commands: res?.length ?? 0,
          });
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning('slash command registration failed', { guildId: guild.id, cause }),
          ),
        ),
      ),
    );
  }),
);
