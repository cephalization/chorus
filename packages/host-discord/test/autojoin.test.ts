import { Discord, DiscordREST } from 'dfx';
import { Context, Effect, Layer, Option } from 'effect';
import { beforeEach, describe, expect, it } from 'vite-plus/test';
import { AutoJoin } from '../src/autojoin.ts';
import { BotConfig } from '../src/config.ts';
import type { VoiceArrival } from '../src/guild-state.ts';
import { GuildState } from '../src/guild-state.ts';
import { Sessions } from '../src/sessions.ts';

beforeEach(() => {
  delete process.env.CHORUS_HOME; // memory store
});

/** The bot is in `botChannel` (or idle) with `occupancy` people counting itself. */
const harness = (botChannel: string | undefined, occupancy: number) => {
  const joins: string[] = [];
  const listeners: Array<(a: VoiceArrival) => void> = [];
  const guilds = Layer.succeed(GuildState, {
    selfId: Effect.succeed('self'),
    occupancy: () => occupancy,
    onArrival: (l: (a: VoiceArrival) => void) => {
      listeners.push(l);
      return () => {};
    },
  } as unknown as Context.Service.Shape<typeof GuildState>);
  const sessions = Layer.succeed(Sessions, {
    get: () => Effect.succeed(botChannel ? Option.some({ channelId: botChannel }) : Option.none()),
    join: (_g: string, channelId: string) =>
      Effect.sync(() => {
        joins.push(channelId);
        botChannel = channelId;
        return { kind: 'joined', generation: 'gen' } as const;
      }),
  } as unknown as Context.Service.Shape<typeof Sessions>);
  const allowed = Discord.Permissions.ViewChannel | Discord.Permissions.Connect;
  const rest = Layer.succeed(DiscordREST, {
    getChannel: (id: string) =>
      Effect.succeed({ id, guild_id: 'g', type: Discord.ChannelTypes.GUILD_VOICE }),
    listGuildRoles: () => Effect.succeed([]),
    getGuildMember: () =>
      Effect.succeed({ roles: [], user: { id: 'self' }, permissions: String(allowed) }),
  } as unknown as DiscordREST['Service']);
  const layer = AutoJoin.layer.pipe(Layer.provide([guilds, sessions, rest, BotConfig.layerTest()]));
  const arrive = (userId: string, channelId: string) =>
    Effect.gen(function* () {
      for (const l of listeners) l({ guildId: 'g', channelId, userId });
      yield* Effect.sleep('20 millis');
    });
  return { layer, joins, arrive };
};

describe('/autojoin', () => {
  it('follows an opted-in user into a channel when idle, and ignores everyone else', async () => {
    const h = harness(undefined, 1);
    await Effect.runPromise(
      Effect.gen(function* () {
        const auto = yield* AutoJoin;
        yield* h.arrive('sam', 'a');
        expect(h.joins).toEqual([]);
        yield* auto.set('g', 'sam', true);
        yield* h.arrive('bo', 'a');
        expect(h.joins).toEqual([]);
        yield* h.arrive('sam', 'a');
        expect(h.joins).toEqual(['a']);
        yield* auto.set('g', 'sam', false);
        yield* h.arrive('sam', 'b');
        expect(h.joins).toEqual(['a']);
      }).pipe(Effect.provide(h.layer), Effect.scoped),
    );
  });

  it('moves with them when left alone, but never abandons a call with other people', async () => {
    const alone = harness('a', 1);
    const busy = harness('a', 2);
    for (const [h, expected] of [
      [alone, ['b']],
      [busy, []],
    ] as const) {
      await Effect.runPromise(
        Effect.gen(function* () {
          const auto = yield* AutoJoin;
          yield* auto.set('g', 'sam', true);
          yield* h.arrive('sam', 'b');
          expect(h.joins).toEqual(expected);
          if (h === busy) {
            expect(yield* auto.follow('g', 'sam', 'b')).toEqual({ kind: 'busy', channelId: 'a' });
          }
        }).pipe(Effect.provide(h.layer), Effect.scoped),
      );
    }
  });
});
