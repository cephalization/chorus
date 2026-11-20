import { Discord, DiscordREST, Perms } from 'dfx';
import { DiscordGateway } from 'dfx/gateway';
import { Cause, Effect, FiberSet, Layer, Option } from 'effect';
import { BotConfig, type BotConfigShape } from './config.ts';
import { GuildState } from './guild-state.ts';
import { metrics } from './metrics.ts';
import { AutoJoin } from './autojoin.ts';
import { checkJoin } from './join-check.ts';
import { Sessions } from './sessions.ts';

const GUILD_ONLY = [Discord.InteractionContextType.GUILD];

/** Registered per server by `RegisterCommands` as the gateway announces each one. */
export const commandDefinitions = [
  { name: 'join', description: 'Join your current voice channel', contexts: GUILD_ONLY },
  { name: 'leave', description: 'Leave the voice channel', contexts: GUILD_ONLY },
  { name: 'status', description: 'Show bot and session status', contexts: GUILD_ONLY },
  {
    name: 'autojoin',
    description: 'Follow you into voice channels you join',
    contexts: GUILD_ONLY,
    options: [
      {
        type: Discord.ApplicationCommandOptionType.BOOLEAN,
        name: 'enabled',
        description: 'true to be followed, false to stop',
        required: true,
      },
    ],
  },
  {
    name: 'consent',
    description: 'Opt in or out of voice processing in this server',
    contexts: GUILD_ONLY,
    options: [
      {
        type: Discord.ApplicationCommandOptionType.BOOLEAN,
        name: 'enabled',
        description: 'true to opt in, false to opt out',
        required: true,
      },
    ],
  },
] satisfies Discord.BulkSetGuildApplicationCommandsRequest;

const SIDE_EFFECTS = new Set(['join', 'leave', 'consent', 'autojoin']);
const EPHEMERAL = Discord.MessageFlags.Ephemeral;
const NO_MENTIONS = { parse: [] };

type Ix = {
  readonly id: string;
  readonly token: string;
  readonly application_id: string;
  readonly guildId: string;
  readonly userId: string;
  readonly memberPermissions: bigint;
  readonly name: string;
  readonly options: ReadonlyArray<{ readonly name: string; readonly value?: unknown }>;
  /** True once *this process* acknowledged the interaction (reply or defer succeeded). */
  acked: boolean;
};

const secs = (since: number) => Math.round((Date.now() - since) / 1000);

export const statusLines = (
  config: BotConfigShape,
  startedAt: number,
  session: Option.Option<{
    state: string;
    channelId: string;
    generation: string;
    since: number;
    activeStreams: number;
    optedOut: number;
  }>,
  consented: boolean,
  loss: Option.Option<string>,
) => {
  const onOff = (b: boolean) => (b ? 'on' : 'off');
  const lines = [
    `release \`${config.release}\` · up ${secs(startedAt)}s · actions ${onOff(config.actionsEnabled)} · capture ${onOff(config.voiceCapture)} · auto-consent ${onOff(config.autoConsent)}`,
    Option.match(session, {
      onNone: () => 'voice: idle',
      onSome: (s) =>
        `voice: ${s.state} in <#${s.channelId}> for ${secs(s.since)}s · gen \`${s.generation.slice(0, 8)}\` · ${s.activeStreams} active streams · ${s.optedOut} opted out`,
    }),
    `your consent: ${onOff(consented)}`,
    `messages: ${metrics.messagesHandled} handled, ${metrics.messagesDropped} dropped, ${metrics.messageErrors} errors`,
    `voice: ${metrics.voiceStreams} streams, ${metrics.voicePackets} packets, ${metrics.voiceGaps} gaps, ${metrics.voiceRejected} rejected`,
  ];
  if (Option.isSome(loss)) {
    lines.push(`⚠️ last session ended unexpectedly: ${loss.value}. Run /join again.`);
  }
  return lines.join('\n');
};

/** Handles INTERACTION_CREATE directly so /join can defer, connect, then edit its reply. */
export const Commands = Layer.effectDiscard(
  Effect.gen(function* () {
    const gateway = yield* DiscordGateway;
    const rest = yield* DiscordREST;
    const config = yield* BotConfig;
    const guilds = yield* GuildState;
    const sessions = yield* Sessions;
    const autoJoin = yield* AutoJoin;
    const inflight = yield* FiberSet.make();
    const startedAt = Date.now();

    const markAcked = (i: Ix) => Effect.tap(() => Effect.sync(() => void (i.acked = true)));
    const reply = (i: Ix, content: string) =>
      rest
        .createInteractionResponse(i.id, i.token, {
          payload: {
            type: Discord.InteractionCallbackTypes.CHANNEL_MESSAGE_WITH_SOURCE,
            data: { content, flags: EPHEMERAL, allowed_mentions: NO_MENTIONS },
          },
        })
        .pipe(markAcked(i));
    const defer = (i: Ix) =>
      rest
        .createInteractionResponse(i.id, i.token, {
          payload: {
            type: Discord.InteractionCallbackTypes.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
            data: { flags: EPHEMERAL },
          },
        })
        .pipe(markAcked(i));
    const edit = (i: Ix, content: string) =>
      rest.updateOriginalWebhookMessage(i.application_id, i.token, {
        payload: { content, allowed_mentions: NO_MENTIONS },
      });

    const join = (i: Ix) =>
      Effect.gen(function* () {
        const channelId = guilds.voiceChannelOf(i.guildId, i.userId);
        if (Option.isNone(channelId)) {
          return yield* reply(i, 'Join a voice channel first, then run /join.');
        }
        const target = channelId.value;
        yield* defer(i);
        const check = yield* checkJoin(i.guildId, target).pipe(
          Effect.provideService(DiscordREST, rest),
          Effect.provideService(GuildState, guilds),
        );
        if (!check.ok) return yield* edit(i, check.reason);
        const mute = check.canSpeak
          ? ''
          : ' (I lack the Speak permission there, so I can listen but not talk.)';
        const r = yield* sessions.join(i.guildId, target);
        if (r.kind === 'failed') return yield* edit(i, `Couldn't join <#${target}>: ${r.reason}.`);
        if (r.kind === 'already') return yield* edit(i, `Already in <#${target}>.`);
        const note =
          config.voiceCapture && config.autoConsent
            ? ' Voice processing is on for everyone by default; `/consent enabled:false` opts you out.'
            : '';
        return yield* edit(i, `Joined <#${target}>.${note}${mute}`);
      });

    const leave = (i: Ix) =>
      Effect.gen(function* () {
        const s = yield* sessions.get(i.guildId);
        if (Option.isNone(s)) return yield* reply(i, "I'm not in a voice channel.");
        const { channelId } = s.value;
        const inChannel = Option.contains(guilds.voiceChannelOf(i.guildId, i.userId), channelId);
        if (!inChannel && !Perms.has(Discord.Permissions.MoveMembers)(i.memberPermissions)) {
          return yield* reply(
            i,
            `You need to be in <#${channelId}> (or have Move Members) to make me leave.`,
          );
        }
        yield* defer(i);
        yield* sessions.leave(i.guildId);
        return yield* edit(i, `Left <#${channelId}>.`);
      });

    const autojoin = (i: Ix) =>
      Effect.gen(function* () {
        const on = i.options.find((o) => o.name === 'enabled')?.value === true;
        yield* defer(i);
        yield* autoJoin.set(i.guildId, i.userId, on);
        if (!on) return yield* edit(i, "Autojoin off: I won't follow you into voice anymore.");
        const base =
          "Autojoin on: I'll follow you when you join a voice channel, unless I'm already in a call with other people.";
        const here = guilds.voiceChannelOf(i.guildId, i.userId);
        if (Option.isNone(here)) return yield* edit(i, base);
        const r = yield* autoJoin.follow(i.guildId, i.userId, here.value);
        const now =
          r.kind === 'joined'
            ? ` Joined <#${here.value}>.`
            : r.kind === 'busy'
              ? ` I'm staying in <#${r.channelId}> for now; others are still there.`
              : r.kind === 'failed'
                ? ` Couldn't join <#${here.value}>: ${r.reason}`
                : '';
        return yield* edit(i, `${base}${now}`);
      });

    const consent = (i: Ix) =>
      Effect.gen(function* () {
        const on = i.options.find((o) => o.name === 'enabled')?.value === true;
        yield* sessions.setConsent(i.guildId, i.userId, on);
        const note = config.voiceCapture
          ? ''
          : ' (voice capture is currently disabled on this instance)';
        return yield* reply(
          i,
          on
            ? `Opted in: your voice may be processed while I'm in your channel${note}. Run /consent false any time.`
            : 'Opted out: your voice will not be processed. Any active processing has stopped.',
        );
      });

    const status = (i: Ix) =>
      Effect.gen(function* () {
        const s = yield* sessions.get(i.guildId);
        const loss = yield* sessions.takeLoss(i.guildId);
        const consented = sessions.hasConsent(i.guildId, i.userId);
        return yield* reply(i, statusLines(config, startedAt, s, consented, loss));
      });

    const dispatch = (i: Ix) => {
      if (SIDE_EFFECTS.has(i.name) && !config.actionsEnabled) {
        return reply(i, 'Actions are disabled on this instance right now. Try again shortly.');
      }
      switch (i.name) {
        case 'join':
          return join(i);
        case 'leave':
          return leave(i);
        case 'consent':
          return consent(i);
        case 'autojoin':
          return autojoin(i);
        case 'status':
          return status(i);
        default:
          return reply(i, 'Unknown command.');
      }
    };

    yield* Effect.forkScoped(
      gateway.handleDispatch('INTERACTION_CREATE', (raw) =>
        Effect.gen(function* () {
          if (raw.type !== Discord.InteractionTypes.APPLICATION_COMMAND) return;
          if (!raw.guild_id || !raw.member || !raw.data || !('name' in raw.data)) return;
          if (config.allowedGuildIds.size && !config.allowedGuildIds.has(raw.guild_id)) return;
          const i: Ix = {
            id: raw.id,
            token: raw.token,
            application_id: raw.application_id,
            guildId: raw.guild_id,
            userId: raw.member.user.id,
            memberPermissions: BigInt(raw.member.permissions ?? 0),
            name: raw.data.name,
            options: ('options' in raw.data ? raw.data.options : undefined) ?? [],
            acked: false,
          };
          // Run each command in its own fiber so a slow /join never blocks other interactions.
          yield* FiberSet.run(inflight)(
            dispatch(i).pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.void
                  : Effect.logError(`command /${i.name} failed`, Cause.squash(cause)).pipe(
                      // Only edit a response this process owns. If another instance already
                      // acknowledged (e.g. redeploy overlap), our reply fails harmlessly instead
                      // of clobbering theirs.
                      Effect.andThen(
                        i.acked
                          ? edit(i, 'Something went wrong.')
                          : reply(i, 'Something went wrong.'),
                      ),
                      Effect.ignore,
                    ),
              ),
              Effect.asVoid,
            ),
          );
        }),
      ),
    );
  }),
);
