import { Hooks, type MessageInput } from '@chorus/core';
import { Discord, DiscordREST } from 'dfx';
import { DiscordGateway } from 'dfx/gateway';
import { Cause, Effect, FiberMap, Layer, Queue } from 'effect';
import { BotConfig, HOST, type BotConfigShape } from './config.ts';
import { GuildState } from './guild-state.ts';
import { metrics } from './metrics.ts';

export const QUEUE_CAP = 100;
export const HANDLER_DEADLINE = '30 seconds';

type Incoming = {
  readonly guild_id?: string | undefined;
  readonly channel_id: string;
  readonly type: number;
  readonly webhook_id?: string | undefined;
  readonly author: { readonly id: string; readonly bot?: boolean | undefined };
};

/** Guild-only, human-authored, ordinary messages in allowed guilds/channels. */
export const shouldRoute = (m: Incoming, selfId: string, config: BotConfigShape): boolean => {
  if (!m.guild_id) return false;
  if (m.author.bot || m.webhook_id || m.author.id === selfId) return false;
  if (m.type !== Discord.MessageType.DEFAULT && m.type !== Discord.MessageType.REPLY) return false;
  if (config.allowedGuildIds.size && !config.allowedGuildIds.has(m.guild_id)) return false;
  if (config.allowedChannelIds.size && !config.allowedChannelIds.has(m.channel_id)) return false;
  return true;
};

/**
 * Per-guild bounded serial dispatch to Hooks.onMessage. Overflow drops the newest message.
 * Content stays in memory only and is never logged.
 */
export const MessageRouter = Layer.effectDiscard(
  Effect.gen(function* () {
    const gateway = yield* DiscordGateway;
    const rest = yield* DiscordREST;
    const config = yield* BotConfig;
    const hooks = yield* Hooks;
    const guilds = yield* GuildState;
    const queues = new Map<string, Queue.Queue<MessageInput>>();
    const workers = yield* FiberMap.make<string>();

    const worker = (queue: Queue.Queue<MessageInput>) =>
      Effect.forever(
        Effect.flatMap(Queue.take(queue), (input) =>
          hooks.onMessage(input).pipe(
            Effect.timeout(HANDLER_DEADLINE),
            Effect.andThen(Effect.sync(() => metrics.messagesHandled++)),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.sync(() => metrics.messageErrors++).pipe(
                    Effect.andThen(Effect.logError('onMessage failed', Cause.squash(cause))),
                  ),
            ),
          ),
        ),
      );

    const enqueue = (guildId: string, input: MessageInput) =>
      Effect.gen(function* () {
        let queue = queues.get(guildId);
        if (!queue) {
          queue = yield* Queue.bounded<MessageInput>(QUEUE_CAP);
          queues.set(guildId, queue);
          yield* FiberMap.run(workers, guildId)(worker(queue));
        }
        if (!Queue.offerUnsafe(queue, input)) metrics.messagesDropped++;
      });

    yield* Effect.forkScoped(
      gateway.handleDispatch('MESSAGE_CREATE', (m) =>
        Effect.gen(function* () {
          if (!shouldRoute(m, yield* guilds.selfId, config) || !m.guild_id) return;
          yield* enqueue(m.guild_id, {
            host: HOST,
            spaceId: m.guild_id,
            roomId: m.channel_id,
            messageId: m.id,
            authorId: m.author.id,
            content: m.content,
            reply: (text) =>
              rest
                .createMessage(m.channel_id, {
                  content: text,
                  message_reference: { message_id: m.id },
                  allowed_mentions: { parse: [], replied_user: false },
                })
                .pipe(Effect.asVoid, Effect.orDie),
          });
        }),
      ),
    );
  }),
);
