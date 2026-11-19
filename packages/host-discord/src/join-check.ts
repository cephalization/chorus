import { Discord, DiscordREST, Perms } from 'dfx';
import { Effect } from 'effect';
import { GuildState } from './guild-state.ts';

export type JoinCheck =
  | { readonly ok: true; readonly canSpeak: boolean }
  | { readonly ok: false; readonly reason: string };

/** Can the bot connect to this voice channel right now? (channel type, permissions, user limit) */
export const checkJoin = (guildId: string, channelId: string) =>
  Effect.gen(function* () {
    const rest = yield* DiscordREST;
    const guilds = yield* GuildState;
    const selfId = yield* guilds.selfId;
    const [channel, roles, me] = yield* Effect.all(
      [
        rest.getChannel(channelId),
        rest.listGuildRoles(guildId),
        rest.getGuildMember(guildId, selfId),
      ],
      { concurrency: 'unbounded' },
    );
    const perms = Perms.forChannel([...roles])(channel as Discord.GuildChannelResponse)(me);
    const has = (p: bigint) => Perms.has(p)(perms);
    if (channel.type !== Discord.ChannelTypes.GUILD_VOICE) {
      return { ok: false, reason: 'Stage channels are not supported yet.' } satisfies JoinCheck;
    }
    if (!has(Discord.Permissions.ViewChannel) || !has(Discord.Permissions.Connect)) {
      return {
        ok: false,
        reason: `I need View Channel and Connect permissions in <#${channelId}>.`,
      } satisfies JoinCheck;
    }
    const limit = 'user_limit' in channel ? (channel.user_limit ?? 0) : 0;
    if (
      limit > 0 &&
      (guilds.occupancy(guildId, channelId) ?? 0) >= limit &&
      !has(Discord.Permissions.MoveMembers)
    ) {
      return { ok: false, reason: `<#${channelId}> is full.` } satisfies JoinCheck;
    }
    return { ok: true, canSpeak: has(Discord.Permissions.Speak) } satisfies JoinCheck;
  });
