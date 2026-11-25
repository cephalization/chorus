import { Readable } from 'node:stream';
import {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  createAudioPlayer,
  createAudioResource,
  type DiscordGatewayAdapterCreator,
  type DiscordGatewayAdapterLibraryMethods,
  EndBehaviorType,
  VoiceConnectionStatus,
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
} from '@discordjs/voice';
import { DiscordGateway } from 'dfx/gateway';
import { Context, Data, Effect, Layer, type Scope } from 'effect';
import { GuildState } from './guild-state.ts';

/** Minimal voice transport the session registry depends on. Lifetime is tied to a Scope. */
export interface VoiceLink {
  /** Fires when a user starts speaking. Returns an unsubscribe function. */
  onSpeakingStart(cb: (userId: string) => void): () => void;
  /** Raw Opus packet stream for one speaker that ends after silence. */
  subscribe(userId: string, endSilenceMs: number): Readable;
  /** Fires once if the connection is lost for good (kicked, network, destroyed). */
  onLost(cb: (reason: string) => void): void;
  /** Play an Ogg Opus clip; resolves when it finishes (or is stopped). */
  play(oggOpus: Uint8Array): Promise<void>;
  stop(): void;
  isPlaying(): boolean;
}

export type ConnectRequest = { guildId: string; channelId: string; selfDeaf: boolean };

export class VoiceConnectError extends Data.TaggedError('VoiceConnectError')<{ reason: string }> {}

export class VoiceTransport extends Context.Service<
  VoiceTransport,
  {
    readonly connect: (
      req: ConnectRequest,
    ) => Effect.Effect<VoiceLink, VoiceConnectError, Scope.Scope>;
  }
>()('@chorus/host-discord/VoiceTransport') {
  /** @discordjs/voice (incl. DAVE via @snazzah/davey) driven by dfx's gateway. */
  static readonly layer = Layer.effect(
    VoiceTransport,
    Effect.gen(function* () {
      const gateway = yield* DiscordGateway;
      const state = yield* GuildState;
      const run = Effect.runForkWith(yield* Effect.context<never>());

      // --- adapter shim: what discord.js normally provides to @discordjs/voice ---
      const adapters = new Map<string, DiscordGatewayAdapterLibraryMethods>();
      const adapterFor =
        (guildId: string): DiscordGatewayAdapterCreator =>
        (methods) => {
          adapters.set(guildId, methods);
          return {
            sendPayload: (payload) => {
              run(gateway.send(payload));
              return true;
            },
            destroy: () => {
              if (adapters.get(guildId) === methods) adapters.delete(guildId);
            },
          };
        };
      yield* Effect.forkScoped(
        gateway.handleDispatch('VOICE_SERVER_UPDATE', (d) =>
          Effect.sync(() => adapters.get(d.guild_id)?.onVoiceServerUpdate(d as never)),
        ),
      );
      yield* Effect.forkScoped(
        gateway.handleDispatch('VOICE_STATE_UPDATE', (d) =>
          Effect.gen(function* () {
            if (!d.guild_id || d.user_id !== (yield* state.selfId)) return;
            adapters.get(d.guild_id)?.onVoiceStateUpdate(d as never);
          }),
        ),
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const a of adapters.values()) a.destroy();
          adapters.clear();
        }),
      );

      const open = ({ guildId, channelId, selfDeaf }: ConnectRequest) =>
        Effect.tryPromise({
          try: async (signal) => {
            getVoiceConnection(guildId)?.destroy(); // never leave a stray connection behind
            const conn = joinVoiceChannel({
              guildId,
              channelId,
              adapterCreator: adapterFor(guildId),
              selfDeaf,
              // Unmuted so the bot can speak; nothing is sent unless a clip plays.
              selfMute: false,
              // DAVE (E2EE) is negotiated by @discordjs/voice; never disable it.
            });
            try {
              await entersState(conn, VoiceConnectionStatus.Ready, signal);
            } catch (err) {
              conn.destroy();
              throw err;
            }
            return conn;
          },
          catch: (err) =>
            new VoiceConnectError({
              reason: err instanceof Error ? err.message : 'voice connect failed',
            }),
        });

      return VoiceTransport.of({
        connect: (req) =>
          Effect.acquireRelease(
            Effect.map(open(req), (conn) => {
              const player = createAudioPlayer({
                behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
              });
              player.on('error', (error) => {
                run(
                  Effect.logWarning('voice playback error', {
                    guildId: req.guildId,
                    reason: error.message,
                  }),
                );
              });
              conn.subscribe(player);
              return { conn, player };
            }),
            ({ conn, player }) =>
              Effect.sync(() => {
                player.stop(true);
                if (conn.state.status !== VoiceConnectionStatus.Destroyed) conn.destroy();
              }),
          ).pipe(
            Effect.map(({ conn, player }): VoiceLink => {
              let lost: ((reason: string) => void) | undefined;
              const fire = (reason: string) => {
                const cb = lost;
                lost = undefined;
                cb?.(reason);
              };
              conn.on(VoiceConnectionStatus.Disconnected, () => {
                // Moves/region changes reconnect on their own; anything else is a loss.
                Promise.race([
                  entersState(conn, VoiceConnectionStatus.Signalling, 5_000),
                  entersState(conn, VoiceConnectionStatus.Connecting, 5_000),
                ]).catch(() => fire('disconnected from voice'));
              });
              conn.on(VoiceConnectionStatus.Destroyed, () => fire('voice connection destroyed'));
              conn.on('error', () => fire('voice connection error'));
              return {
                onSpeakingStart(cb) {
                  conn.receiver.speaking.on('start', cb);
                  return () => void conn.receiver.speaking.off('start', cb);
                },
                subscribe: (userId, endSilenceMs) =>
                  conn.receiver.subscribe(userId, {
                    // End a speaker stream after a pause; the next utterance gets a new one.
                    end: { behavior: EndBehaviorType.AfterSilence, duration: endSilenceMs },
                  }),
                onLost(cb) {
                  lost = cb;
                },
                play: (ogg) =>
                  new Promise<void>((resolve, reject) => {
                    const resource = createAudioResource(Readable.from([Buffer.from(ogg)]), {
                      inputType: StreamType.OggOpus,
                    });
                    const done = () => {
                      player.off('stateChange', onState);
                      player.off('error', onError);
                    };
                    const onState = () => {
                      if (player.state.status === AudioPlayerStatus.Idle) {
                        done();
                        resolve();
                      }
                    };
                    const onError = (err: Error) => {
                      done();
                      reject(err);
                    };
                    player.on('stateChange', onState);
                    player.on('error', onError);
                    player.play(resource);
                  }),
                stop: () => void player.stop(true),
                isPlaying: () => player.state.status !== AudioPlayerStatus.Idle,
              };
            }),
          ),
      });
    }),
  );
}
