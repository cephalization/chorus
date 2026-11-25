import { DiscordGateway } from 'dfx/gateway';
import { DiscordREST } from 'dfx';
import { Context, Deferred, Effect, Layer, Option } from 'effect';

export type VoiceArrival = {
  readonly guildId: string;
  readonly channelId: string;
  readonly userId: string;
};

type VoiceEntry = { readonly channelId: string };

export type VoiceDeparture = {
  readonly guildId: string;
  readonly channelId: string;
  readonly userId: string;
};

export type GuildStateShape = {
  readonly onVoiceDeparture: (listener: (event: VoiceDeparture) => void) => () => void;
  /** Resolves once the gateway has sent READY. */
  readonly selfId: Effect.Effect<string>;
  readonly isReady: Effect.Effect<boolean>;
  readonly voiceChannelOf: (guildId: string, userId: string) => Option.Option<string>;
  readonly onArrival: (listener: (arrival: VoiceArrival) => void) => () => void;
  readonly occupancy: (guildId: string, channelId: string) => number | null;
  /** Bot check with a cache fed by gateway member data, falling back to REST. */
  readonly isBot: (guildId: string, userId: string) => Effect.Effect<boolean>;
  /** nickname > global name > username, from gateway member data or REST. */
  readonly displayName: (guildId: string, userId: string) => Effect.Effect<string>;
};

type MemberLike = {
  readonly nick?: string | null | undefined;
  readonly user?: {
    readonly id: string;
    readonly username: string;
    readonly global_name?: string | null | undefined;
    readonly bot?: boolean | undefined;
  };
};
const nameOf = (m: MemberLike) => m.nick || m.user?.global_name || m.user?.username || 'someone';

/** Gateway-fed per-guild voice state (dfx doesn't cache voice states). */
export class GuildState extends Context.Service<GuildState, GuildStateShape>()(
  '@chorus/host-discord/GuildState',
) {
  static readonly layer = Layer.effect(
    GuildState,
    Effect.gen(function* () {
      const gateway = yield* DiscordGateway;
      const rest = yield* DiscordREST;
      const self = yield* Deferred.make<string>();
      let ready = false;
      const voice = new Map<string, Map<string, VoiceEntry>>();
      const completeVoice = new Set<string>();
      const arrivals = new Set<(arrival: VoiceArrival) => void>();
      const bots = new Map<string, boolean>();
      const departures = new Set<(event: VoiceDeparture) => void>();
      const names = new Map<string, string>(); // `${guildId}:${userId}`
      const remember = (guildId: string, m: MemberLike) => {
        if (!m.user) return;
        bots.set(m.user.id, !!m.user.bot);
        names.set(`${guildId}:${m.user.id}`, nameOf(m));
      };

      const setVoice = (guildId: string, userId: string, channelId: string | null | undefined) => {
        let g = voice.get(guildId);
        if (!channelId) return void g?.delete(userId);
        if (!g) voice.set(guildId, (g = new Map()));
        g.set(userId, { channelId });
      };

      yield* Effect.addFinalizer(() => Effect.sync(() => void (ready = false)));

      yield* Effect.forkScoped(
        gateway.handleDispatch('READY', (d) =>
          Effect.sync(() => {
            voice.clear();
            completeVoice.clear();
            ready = true;
          }).pipe(Effect.andThen(Deferred.succeed(self, d.user.id))),
        ),
      );
      yield* Effect.forkScoped(
        gateway.handleDispatch('GUILD_CREATE', (g) =>
          Effect.sync(() => {
            voice.delete(g.id);
            completeVoice.delete(g.id);
            if (Array.isArray(g.voice_states)) completeVoice.add(g.id);
            for (const m of g.members ?? []) remember(g.id, m);
            for (const vs of g.voice_states ?? []) setVoice(g.id, vs.user_id, vs.channel_id);
          }),
        ),
      );
      yield* Effect.forkScoped(
        gateway.handleDispatch('GUILD_DELETE', (g) =>
          Effect.sync(() => {
            voice.delete(g.id);
            completeVoice.delete(g.id);
          }),
        ),
      );
      yield* Effect.forkScoped(
        gateway.handleDispatch('VOICE_STATE_UPDATE', (vs) =>
          Effect.sync(() => {
            if (!vs.guild_id) return;
            if (vs.member) remember(vs.guild_id, vs.member);
            const previous = voice.get(vs.guild_id)?.get(vs.user_id)?.channelId;
            setVoice(vs.guild_id, vs.user_id, vs.channel_id);
            if (previous && previous !== vs.channel_id) {
              for (const listener of departures)
                listener({ guildId: vs.guild_id, channelId: previous, userId: vs.user_id });
            }
            if (
              ready &&
              completeVoice.has(vs.guild_id) &&
              vs.channel_id &&
              previous !== vs.channel_id
            ) {
              for (const listener of arrivals)
                listener({ guildId: vs.guild_id, channelId: vs.channel_id, userId: vs.user_id });
            }
          }),
        ),
      );

      return GuildState.of({
        onVoiceDeparture: (listener) => {
          departures.add(listener);
          return () => void departures.delete(listener);
        },
        onArrival: (listener) => {
          arrivals.add(listener);
          return () => void arrivals.delete(listener);
        },
        selfId: Deferred.await(self),
        isReady: Effect.sync(() => ready),
        voiceChannelOf: (guildId, userId) =>
          Option.fromNullishOr(voice.get(guildId)?.get(userId)?.channelId),
        occupancy: (guildId, channelId) => {
          if (!ready || !completeVoice.has(guildId)) return null;
          let n = 0;
          for (const v of voice.get(guildId)?.values() ?? []) if (v.channelId === channelId) n++;
          return n;
        },
        displayName: (guildId, userId) => {
          const known = names.get(`${guildId}:${userId}`);
          if (known) return Effect.succeed(known);
          return rest.getGuildMember(guildId, userId).pipe(
            Effect.map((m) => {
              remember(guildId, m);
              return nameOf(m);
            }),
            Effect.orElseSucceed(() => 'someone'),
          );
        },
        isBot: (guildId, userId) => {
          const known = bots.get(userId);
          if (known !== undefined) return Effect.succeed(known);
          return rest.getGuildMember(guildId, userId).pipe(
            Effect.map((m) => !!m.user.bot),
            Effect.tap((b) => Effect.sync(() => bots.set(userId, b))),
            // Unknown => treat as bot so we never capture someone we can't classify.
            Effect.orElseSucceed(() => true),
          );
        },
      });
    }),
  );
}
