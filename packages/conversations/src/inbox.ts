import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Config, Context, Data, Effect, Layer, PubSub } from 'effect';

/** One line of a conversation's JSONL file. `t` is epoch milliseconds. */
export type ConversationEvent =
  | {
      readonly type: 'session_started';
      readonly t: number;
      readonly host: string;
      readonly roomId: string;
      readonly spaceId?: string | undefined;
      /** The session was held before and has been opened again; earlier events precede this. */
      readonly resumed?: true | undefined;
    }
  | {
      /** Something a person said, as transcribed (expect errors and dropped words), or typed. */
      readonly type: 'utterance';
      readonly t: number;
      readonly speakerId: string;
      readonly speaker: string;
      readonly text: string;
      readonly voicedMs: number;
      /** People in the room including the agent, when the host could say. */
      readonly occupants?: number | undefined;
      /** The host verified this speaker and the agent were alone together. */
      readonly oneOnOne?: true | undefined;
      /** The line was typed, not spoken: `text` is exact and `voicedMs` is 0. */
      readonly typed?: true | undefined;
      /** The host verified this speaker owns the deployment. */
      readonly owner?: true | undefined;
    }
  | {
      /** What the agent actually said aloud; `interrupted` when it was cut off part-way. */
      readonly type: 'said';
      readonly t: number;
      readonly text: string;
      readonly interrupted?: true;
    }
  | {
      readonly type: 'participant_joined' | 'participant_left';
      readonly t: number;
      readonly participantId: string;
      readonly name: string;
      /** The host verified this participant owns the deployment. */
      readonly owner?: true | undefined;
    }
  | {
      /**
       * A worker is showing a server it runs in the sandbox to the people here, on this port
       * of the sandbox; null when it stopped. The latest one counts.
       */
      readonly type: 'preview';
      readonly t: number;
      readonly port: number | null;
    }
  | {
      /** An agent put files in front of the people here: paths under the workspace directory. */
      readonly type: 'shown';
      readonly t: number;
      readonly paths: ReadonlyArray<string>;
      readonly caption?: string | undefined;
    }
  | {
      /**
       * The GitHub repository this session is about, as `owner/name`, set when the session was
       * made or later. The latest one counts; null removes it.
       */
      readonly type: 'repo';
      readonly t: number;
      readonly repo: string | null;
      /** Who set it, when known. */
      readonly by?: string | undefined;
    }
  | {
      /** A participant stopped the agent's speech on purpose (a stop button). */
      readonly type: 'interrupt';
      readonly t: number;
      readonly participantId: string;
      readonly name: string;
    }
  | { readonly type: 'session_ended'; readonly t: number; readonly reason: string };

export class InboxError extends Data.TaggedError('InboxError')<{ reason: string }> {}

/** Conversation ids become file names. */
export const safeId = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, '_');

/**
 * Where conversations land for the agent to read: one append-only JSONL file per conversation.
 * Swap the layer to put them somewhere else (a sandbox filesystem, object storage, a database).
 */
export class Inbox extends Context.Service<
  Inbox,
  {
    readonly append: (
      conversationId: string,
      event: ConversationEvent,
    ) => Effect.Effect<void, InboxError>;
    readonly read: (
      conversationId: string,
    ) => Effect.Effect<ReadonlyArray<ConversationEvent>, InboxError>;
  }
>()('@chorus/conversations/Inbox') {
  /** `<CHORUS_HOME>/conversations/<conversationId>.jsonl` (CHORUS_HOME defaults to `./.chorus`). */
  static readonly files = Layer.effect(
    Inbox,
    Effect.gen(function* () {
      const home = yield* Config.String('CHORUS_HOME').pipe(Config.withDefault('.chorus'));
      const dir = join(home, 'conversations');
      const run = <A>(f: () => Promise<A>) =>
        Effect.tryPromise({ try: f, catch: (e) => new InboxError({ reason: String(e) }) });
      yield* run(() => mkdir(dir, { recursive: true }));
      const file = (id: string) => join(dir, `${safeId(id)}.jsonl`);
      return Inbox.of({
        append: (id, event) => run(() => appendFile(file(id), `${JSON.stringify(event)}\n`)),
        read: (id) =>
          run(async () => {
            const text = await readFile(file(id), 'utf8').catch((e: NodeJS.ErrnoException) => {
              if (e.code === 'ENOENT') return '';
              throw e;
            });
            return text
              .split('\n')
              .filter(Boolean)
              .map((line) => JSON.parse(line) as ConversationEvent);
          }),
      });
    }),
  );

  /** In-memory stand-in for tests. */
  static readonly memory = Layer.sync(Inbox, () => {
    const events = new Map<string, ConversationEvent[]>();
    return Inbox.of({
      append: (id, event) =>
        Effect.sync(() => void events.set(id, [...(events.get(id) ?? []), event])),
      read: (id) => Effect.sync(() => events.get(id) ?? []),
    });
  });
}

export type FeedItem = { readonly conversationId: string; readonly event: ConversationEvent };

/** Live notifications of what lands in the inbox, for whatever subscribes to it. */
export class InboxFeed extends Context.Service<InboxFeed, PubSub.PubSub<FeedItem>>()(
  '@chorus/conversations/InboxFeed',
) {
  /** Slow subscribers lose the oldest notifications; the inbox itself stays complete. */
  static readonly layer = Layer.effect(InboxFeed, PubSub.sliding<FeedItem>(256));
}

/** Wrap an Inbox layer so every successful append is also published to the InboxFeed. */
export const publishing = <E, R>(inbox: Layer.Layer<Inbox, E, R>) =>
  Layer.effect(
    Inbox,
    Effect.gen(function* () {
      const inner = yield* Inbox;
      const feed = yield* InboxFeed;
      return Inbox.of({
        read: inner.read,
        append: (conversationId, event) =>
          inner
            .append(conversationId, event)
            .pipe(Effect.tap(() => PubSub.publish(feed, { conversationId, event }))),
      });
    }),
  ).pipe(Layer.provide(inbox));
