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
      /** Images the person sent with the line: paths in the workspace. */
      readonly attachments?: ReadonlyArray<string> | undefined;
      /** The host verified this speaker owns the deployment. */
      readonly owner?: true | undefined;
      /** The line was said in another conversation and moved here; `t` is when it was said. */
      readonly movedFrom?: string | undefined;
      /** A copy of a line said in another conversation, which keeps it too (a request for work). */
      readonly copiedFrom?: string | undefined;
    }
  | {
      /** What the agent actually said aloud; `interrupted` when it was cut off part-way. */
      readonly type: 'said';
      readonly t: number;
      readonly text: string;
      readonly interrupted?: true;
      readonly movedFrom?: string | undefined;
    }
  | {
      /**
       * Lines were moved out of this conversation into another. `ts` are the times of the moved
       * lines, which is how they are told apart here; they no longer count as part of this one.
       */
      readonly type: 'moved';
      readonly t: number;
      readonly to: string;
      readonly ts: ReadonlyArray<number>;
      readonly by?: string | undefined;
    }
  | {
      /** The agent opened a session for a piece of work asked for here (the main room). */
      readonly type: 'session_opened';
      readonly t: number;
      readonly sessionId: string;
      readonly title: string;
    }
  | {
      /** The agent put another session in front of the people here, as a card that opens it. */
      readonly type: 'session_shown';
      readonly t: number;
      readonly sessionId: string;
      readonly title: string;
    }
  | {
      /**
       * A piece of work by a worker for this conversation, as it goes: `started` (with what
       * was asked and by whom), `progress` (the worker's report), `told` (a line said here was
       * given to the worker while it worked), and `finished` or `failed` (with the result in a
       * sentence and the note's path). Events of one piece of work share its `id`.
       */
      readonly type: 'work';
      readonly t: number;
      readonly id: string;
      readonly state: 'started' | 'progress' | 'told' | 'finished' | 'failed';
      readonly worker?: string | undefined;
      readonly ask?: string | undefined;
      readonly by?: string | undefined;
      readonly text?: string | undefined;
      readonly note?: string | undefined;
    }
  | {
      /** The session was given a new title; the latest one is its name. */
      readonly type: 'session_titled';
      readonly t: number;
      readonly title: string;
    }
  | {
      /** A worker's command was given the values of these secrets, for this conversation's work. */
      readonly type: 'secret_used';
      readonly t: number;
      readonly names: ReadonlyArray<string>;
      readonly agent: string;
    }
  | {
      /**
       * A worker called a tool of the integrations service, or ran a program there, with the
       * connection of the person this conversation's work is for.
       */
      readonly type: 'integration_used';
      readonly t: number;
      /** The tool's path (`tools.github.issues.create`), or `program` for a program. */
      readonly what: string;
      readonly agent: string;
      /** The person whose connection it was made with. */
      readonly by: string;
      readonly ok: boolean;
    }
  | {
      /**
       * A person allowed their own accounts (their connection to the integrations service and
       * their secrets) for work anyone asks for in this conversation, or withdrew that.
       */
      readonly type: 'accounts';
      readonly t: number;
      readonly by: string;
      readonly byId: string;
      readonly allowed: boolean;
      /** In the console's switch, or by saying so in the conversation. */
      readonly how: 'console' | 'said';
    }
  | {
      /** The session stopped being listed as open (its work is finished, or it was idle), or was opened again. */
      readonly type: 'archived' | 'reopened';
      readonly t: number;
      readonly by?: string | undefined;
      readonly reason?: string | undefined;
    }
  | {
      /**
       * The talk here has been about other work for a while: people are offered a move to
       * the session it belongs to (`to`), or to a new one (`to` null, `title` suggested).
       * `since` is when the off-topic talk began.
       */
      readonly type: 'move_prompt';
      readonly t: number;
      readonly id: string;
      readonly to: string | null;
      readonly title: string;
      readonly since: number;
    }
  | {
      /** Someone accepted a move prompt: they went to `to`, and the off-topic lines went there. */
      readonly type: 'move_taken';
      readonly t: number;
      readonly id: string;
      readonly to: string;
      readonly title: string;
      readonly by: string;
      readonly byId: string;
    }
  | {
      /** The agent opened something beside the conversation for one person, who asked to see it. */
      readonly type: 'opened';
      readonly t: number;
      readonly what: 'preview' | 'session';
      /** For a session, its id. */
      readonly target?: string | undefined;
      readonly openFor: string;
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
      /** The participant who asked to see them: for that person they open beside the conversation. */
      readonly openFor?: string | undefined;
      readonly movedFrom?: string | undefined;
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
      /**
       * Where work asked for in the main room went, and why. `to` is the session it was given
       * to, or the main room for a lookup done there. `reference`: the line named a pull
       * request, issue or branch of that session. `same work`: the classifier judged it to
       * continue that session (`about`). `lookup`: no session matched and it is not long work
       * (`own`, the probability that it is). `new`: long work that no open session continues.
       * `promoted`: a lookup that ran more commands than a quick lookup does, and was given
       * a session while it ran.
       */
      readonly type: 'routed';
      readonly t: number;
      /** The start of the line that asked. */
      readonly ask: string;
      readonly to: string;
      readonly why: 'reference' | 'same work' | 'lookup' | 'new' | 'promoted';
      readonly own?: number | undefined;
      readonly about?: number | undefined;
    }
  | {
      /**
       * The git checkout this session's worker is using: the directory and branch its last
       * command ended in. The latest one counts. `dir` is as the sandbox sees it.
       */
      readonly type: 'checkout';
      readonly t: number;
      readonly dir: string;
      readonly branch: string | null;
    }
  | {
      /** A person changed a file of this session's checkout in the console. */
      readonly type: 'edited';
      readonly t: number;
      readonly path: string;
      readonly by: string;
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
