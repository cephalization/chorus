import { Config, Context, Effect, Layer, Option, Redacted } from 'effect';

/** The `host` on every session and message this adapter produces. */
export const HOST = 'discord';

export type BotConfigShape = {
  readonly token: Redacted.Redacted;
  readonly allowedGuildIds: ReadonlySet<string>;
  readonly allowedChannelIds: ReadonlySet<string>;
  /** The Discord user id of the person who runs this deployment; empty when not set. */
  readonly ownerId: string;
  readonly actionsEnabled: boolean;
  readonly voiceCapture: boolean;
  readonly autoConsent: boolean;
  /** A speaker's utterance ends after this much silence (Discord stops sending packets). */
  readonly endSilenceMs: number;
  readonly port: Option.Option<number>;
  readonly release: string;
};

const idList = (name: string) =>
  Config.String(name).pipe(
    Config.withDefault(''),
    Config.map(
      (v): ReadonlySet<string> =>
        new Set(
          v
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        ),
    ),
  );

const flag = (name: string, fallback: boolean) =>
  Config.String(name).pipe(
    Config.withDefault(''),
    Config.map((v) => (v === '' ? fallback : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase()))),
  );

export const botConfig = Config.all({
  token: Config.Redacted('DISCORD_TOKEN'),
  allowedGuildIds: idList('ALLOWED_GUILD_IDS'),
  allowedChannelIds: idList('ALLOWED_CHANNEL_IDS'),
  /** The Discord user id of the person who runs this deployment; empty when not set. */
  ownerId: Config.String('DISCORD_OWNER_ID').pipe(Config.withDefault('')),
  actionsEnabled: flag('ACTIONS_ENABLED', true),
  voiceCapture: flag('VOICE_CAPTURE', false),
  // A personal assistant in your own server: people are heard unless they opt out.
  autoConsent: flag('AUTO_CONSENT', true),
  endSilenceMs: Config.Int('VOICE_END_SILENCE_MS').pipe(Config.withDefault(700)),
  port: Config.Int('PORT').pipe(Config.option),
  release: Config.String('RELEASE').pipe(
    Config.withDefault('local'),
    Config.map((s) => s.slice(0, 7)),
  ),
});

export class BotConfig extends Context.Service<BotConfig, BotConfigShape>()(
  '@chorus/host-discord/BotConfig',
) {
  static readonly layer = Layer.effect(BotConfig, Effect.map(botConfig, BotConfig.of));
  static readonly layerTest = (overrides: Partial<BotConfigShape> = {}) =>
    Layer.succeed(
      BotConfig,
      BotConfig.of({
        token: Redacted.make('test'),
        allowedGuildIds: new Set(),
        allowedChannelIds: new Set(),
        ownerId: '',
        actionsEnabled: true,
        voiceCapture: true,
        autoConsent: false,
        endSilenceMs: 700,
        port: Option.none(),
        release: 'test',
        ...overrides,
      }),
    );
}
