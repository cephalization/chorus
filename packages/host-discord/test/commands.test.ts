import { Discord, DiscordREST } from 'dfx';
import { DiscordGateway } from 'dfx/gateway';
import { Context, Deferred, Effect, Layer, Option } from 'effect';
import { expect, it } from 'vite-plus/test';
import { AutoJoin } from '../src/autojoin.ts';
import { Commands, commandDefinitions } from '../src/commands.ts';
import { BotConfig } from '../src/config.ts';
import { GuildState } from '../src/guild-state.ts';
import { Sessions } from '../src/sessions.ts';

it.each([
  { actionsEnabled: true, inChannel: true, moderator: false, leaves: true, message: 'Left <#c>.' },
  {
    actionsEnabled: false,
    inChannel: true,
    moderator: false,
    leaves: false,
    message: 'Actions are disabled',
  },
  {
    actionsEnabled: true,
    inChannel: false,
    moderator: false,
    leaves: false,
    message: 'You need to be in <#c>',
  },
  { actionsEnabled: true, inChannel: false, moderator: true, leaves: true, message: 'Left <#c>.' },
])('/leave respects action and channel permissions: %j', async (scenario) => {
  expect(commandDefinitions.map((command) => command.name)).toContain('leave');
  const left: string[] = [];
  await Effect.runPromise(
    Effect.gen(function* () {
      const ready = yield* Deferred.make<(data: unknown) => Effect.Effect<void>>();
      const response = yield* Deferred.make<string>();
      const gateway = Layer.succeed(DiscordGateway, {
        handleDispatch: (_event: string, handler: (data: unknown) => Effect.Effect<void>) =>
          Deferred.succeed(ready, handler).pipe(Effect.andThen(Effect.never)),
      } as unknown as Context.Service.Shape<typeof DiscordGateway>);
      const rest = Layer.succeed(DiscordREST, {
        createInteractionResponse: (
          _id: string,
          _token: string,
          body: { payload: { data?: { content?: string } } },
        ) =>
          body.payload.data?.content
            ? Deferred.succeed(response, body.payload.data.content)
            : Effect.void,
        updateOriginalWebhookMessage: (
          _id: string,
          _token: string,
          body: { payload: { content: string } },
        ) => Deferred.succeed(response, body.payload.content),
      } as unknown as DiscordREST['Service']);
      const guilds = Layer.succeed(GuildState, {
        voiceChannelOf: () => (scenario.inChannel ? Option.some('c') : Option.none()),
      } as unknown as Context.Service.Shape<typeof GuildState>);
      const sessions = Layer.succeed(Sessions, {
        get: () => Effect.succeed(Option.some({ channelId: 'c' })),
        leave: (guildId: string) =>
          Effect.sync(() => {
            left.push(guildId);
            return true;
          }),
      } as unknown as Context.Service.Shape<typeof Sessions>);
      yield* Layer.build(
        Commands.pipe(
          Layer.provide([
            gateway,
            rest,
            guilds,
            sessions,
            AutoJoin.layerTest,
            BotConfig.layerTest({ actionsEnabled: scenario.actionsEnabled }),
          ]),
        ),
      );
      const send = yield* Deferred.await(ready);
      yield* send({
        type: Discord.InteractionTypes.APPLICATION_COMMAND,
        id: 'interaction',
        token: 'token',
        application_id: 'app',
        guild_id: 'g',
        member: {
          user: { id: 'u' },
          permissions: String(scenario.moderator ? Discord.Permissions.MoveMembers : 0n),
        },
        data: { name: 'leave' },
      });
      expect(yield* Deferred.await(response)).toContain(scenario.message);
      expect(left).toEqual(scenario.leaves ? ['g'] : []);
    }).pipe(Effect.scoped, Effect.timeout('2 seconds')),
  );
});
