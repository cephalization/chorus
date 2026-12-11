import { Context, Data, Effect, Layer, type Scope, Stream } from 'effect';

/**
 * A live voice session on some host (Discord, a hand-rolled voice server, …).
 * Nothing here is host-specific: agents address sessions by `sessionId` alone.
 */
export type SessionRef = {
  /** Unique per connection; a fresh one on every join, so stale work can be told apart. */
  readonly sessionId: string;
  /** Which host adapter owns the session, e.g. `discord`. */
  readonly host: string;
  /** The room on that host (Discord: voice channel id). */
  readonly roomId: string;
  /** Host-level grouping of rooms, when the host has one (Discord: guild id). */
  readonly spaceId?: string | undefined;
};

/** What the host can observe about the room, sampled on demand. */
export type RoomContext = {
  /** Everyone in the room including the agent; null when the host can't say. */
  readonly occupantCount: number | null;
  /** The host verified that the agent and the current speaker are alone together. */
  readonly oneOnOne: boolean;
};

export const unknownRoomContext: RoomContext = { occupantCount: null, oneOnOne: false };

/**
 * One utterance from one speaker. Cancellation is Effect interruption: the handler is
 * interrupted on leave, consent revocation, queue overflow, or shutdown.
 */
export type VoiceInput = SessionRef & {
  readonly context: () => Effect.Effect<RoomContext>;
  /** The session's scope: fork work here that should outlive this utterance. */
  readonly scope: Scope.Scope;
  /** Requests teardown outside the calling fiber, which belongs to this session. */
  readonly leave: Effect.Effect<void>;
  readonly speakerId: string;
  /** Best-effort display name. */
  readonly speakerName: string;
  /** The host verified this speaker owns the deployment. */
  readonly speakerOwner?: boolean | undefined;
  /** Each element is one raw Opus packet (not Ogg/WAV/PCM/RTP); ends after a pause. */
  readonly packets: Stream.Stream<Uint8Array>;
  readonly format: { codec: 'opus'; container: 'raw-packets'; clockRate: 48000 };
};

/** One line a participant typed into a session. It is already text: nothing is transcribed. */
/** `resumed` when the host opened an earlier session again under the same id. */
export type SessionStartInput = SessionRef & { readonly resumed?: boolean | undefined };

export type TextInput = SessionRef & {
  readonly context: () => Effect.Effect<RoomContext>;
  readonly speakerId: string;
  readonly speakerName: string;
  /** The host verified this speaker owns the deployment. */
  readonly speakerOwner?: boolean | undefined;
  readonly text: string;
  /** Images sent with the line: paths in the workspace, e.g. `/files/<session>/a.png`. */
  readonly attachments?: ReadonlyArray<string> | undefined;
};

/** A participant asked for the agent's speech to stop now (a stop button, a hardware key). */
export type InterruptInput = SessionRef & {
  readonly participantId: string;
  readonly displayName: string;
};

export type ParticipantInput = SessionRef & {
  readonly participantId: string;
  readonly displayName: string;
  /** The host verified this participant owns the deployment. */
  readonly owner?: boolean | undefined;
  /** Whether they are in the room right now; re-check after slow work (synthesis, a model call). */
  readonly isPresent: Effect.Effect<boolean>;
};

export type SessionEndReason = 'left' | 'replaced' | 'lost' | 'shutdown';

export type SessionEndInput = SessionRef & {
  readonly reason: SessionEndReason;
  /** False once the connection is gone: there is nobody left to talk to. */
  readonly connected: boolean;
};

export type MessageInput = {
  readonly host: string;
  readonly roomId: string;
  readonly spaceId?: string | undefined;
  readonly messageId: string;
  readonly authorId: string;
  readonly content: string;
  /** Reply in the originating room. */
  readonly reply: (text: string) => Effect.Effect<void>;
};

export type Handlers = {
  /** Text message in a room the host routes. */
  readonly onMessage: (input: MessageInput) => Effect.Effect<void, unknown>;
  /** One speaker's utterance; at most one consumer. */
  readonly onVoiceStream: (input: VoiceInput) => Effect.Effect<void, unknown>;
  /** A line typed into a live session, handled like an utterance that needs no transcription. */
  readonly onText?: (input: TextInput) => Effect.Effect<void, unknown>;
  /** Stop the agent's speech in a session and drop the replies it has queued. */
  readonly onInterrupt?: (input: InterruptInput) => Effect.Effect<void, unknown>;
  /** Connected and able to play audio. Participant hooks wait for this to finish. */
  readonly onSessionStart?: (input: SessionStartInput) => Effect.Effect<void, unknown>;
  /** Runs before teardown (bounded by the host), so a last word is possible when connected. */
  readonly onSessionEnd?: (input: SessionEndInput) => Effect.Effect<void, unknown>;
  readonly onParticipantJoin?: (input: ParticipantInput) => Effect.Effect<void, unknown>;
  readonly onParticipantLeave?: (input: ParticipantInput) => Effect.Effect<void, unknown>;
};

/**
 * Sessions that have been held before, for a host that can open one again. Whatever keeps the
 * record of conversations provides it; without one, nothing is found.
 */
export const SessionRecords = Context.Reference<{
  readonly find: (sessionId: string) => Effect.Effect<SessionRef | undefined>;
}>('@chorus/core/SessionRecords', {
  defaultValue: () => ({ find: () => Effect.succeed(undefined) }),
});

/**
 * The id of the main room: the one session that is always open, where people land. Work asked
 * for in it is done in a session of its own. (`@chorus/host-web/protocol` has the same value.)
 */
export const MAIN_SESSION_ID = 'main';

/**
 * Opening a session without a person doing it: the agent opens one for a piece of work asked
 * for somewhere else. A host that can hold such sessions provides it; without one, nothing is
 * opened and `create` gives undefined.
 */
export const SessionMaker = Context.Reference<{
  readonly create: (input: { readonly title: string }) => Effect.Effect<SessionRef | undefined>;
  /** Open an earlier session again, when it is one of this host's and has ended. */
  readonly reopen: (sessionId: string) => Effect.Effect<boolean>;
}>('@chorus/core/SessionMaker', {
  defaultValue: () => ({
    create: () => Effect.succeed(undefined),
    reopen: () => Effect.succeed(false),
  }),
});

/** What the agent does with a host's events. Hosts depend on this; features provide it. */
export class Hooks extends Context.Service<Hooks, Handlers>()('@chorus/core/Hooks') {
  static readonly noop: Handlers = {
    onMessage: () => Effect.void,
    onVoiceStream: ({ packets }) => Stream.runDrain(packets),
  };

  /** Build a Hooks layer from partial handler sets; see {@link compose}. */
  static readonly layer = (...parts: ReadonlyArray<Partial<Handlers>>) =>
    Layer.succeed(Hooks, compose(...parts));
}

export class VoiceOutputError extends Data.TaggedError('VoiceOutputError')<{ reason: string }> {}

/**
 * Playback into live sessions. Hosts provide it; features depend on it.
 * `play` resolves when the clip finishes; interrupting it stops playback immediately.
 */
export class VoiceOutput extends Context.Service<
  VoiceOutput,
  {
    /** Ogg Opus bytes. Fails if the session is no longer live. */
    readonly play: (
      sessionId: string,
      oggOpus: Uint8Array,
    ) => Effect.Effect<void, VoiceOutputError>;
    /** Stop whatever is playing in the session (barge-in). */
    readonly stop: (sessionId: string) => Effect.Effect<void>;
    readonly isPlaying: (sessionId: string) => boolean;
  }
>()('@chorus/core/VoiceOutput') {}

/** Content-free voice counters. */
export type VoiceStats = { streams: number; packets: number; bytes: number };

/** Baseline voice handler: drains and discards packets, counting only sizes. Never retains audio. */
export const discardVoice =
  (stats: VoiceStats): Handlers['onVoiceStream'] =>
  ({ packets }) =>
    Effect.suspend(() => {
      stats.streams++;
      return Stream.runForEach(packets, (pkt) =>
        Effect.sync(() => {
          stats.packets++;
          stats.bytes += pkt.byteLength;
        }),
      );
    });

/** Merge partial handler sets: every handler runs in order, except at most one onVoiceStream. */
export const compose = (...parts: ReadonlyArray<Partial<Handlers>>): Handlers => {
  const voice = parts.flatMap((p) => (p.onVoiceStream ? [p.onVoiceStream] : []));
  if (voice.length > 1) throw new Error('only one onVoiceStream consumer is supported');
  const all = <K extends Exclude<keyof Handlers, 'onVoiceStream'>>(key: K) => {
    const fns = parts.flatMap((p) => (p[key] ? [p[key]] : [])) as ReadonlyArray<
      (input: never) => Effect.Effect<void, unknown>
    >;
    return (input: Parameters<NonNullable<Handlers[K]>>[0]) =>
      Effect.forEach(fns, (f) => f(input as never), { discard: true });
  };
  return {
    onMessage: all('onMessage'),
    onVoiceStream: voice[0] ?? Hooks.noop.onVoiceStream,
    onText: all('onText'),
    onInterrupt: all('onInterrupt'),
    onSessionStart: all('onSessionStart'),
    onSessionEnd: all('onSessionEnd'),
    onParticipantJoin: all('onParticipantJoin'),
    onParticipantLeave: all('onParticipantLeave'),
  };
};

/**
 * What the runtime is doing, for whoever is watching (an operations console, a test). Unlike
 * the conversation inbox this is not a record: it is live, lossy, and may carry content.
 * `t` is epoch milliseconds.
 */
export type ActivityEvent =
  | {
      /** One line was classified: the probabilities returned and the resulting decision. */
      readonly type: 'classification';
      readonly t: number;
      readonly sessionId: string;
      readonly classifier: 'turn' | 'overlap';
      readonly decision: string;
      readonly ms: number;
      readonly speaker: string;
      readonly text: string;
      readonly verdict: Readonly<Record<string, number>>;
    }
  | {
      readonly type: 'agent_turn_started';
      readonly t: number;
      readonly agent: string;
      readonly turn: string;
      readonly message: string;
    }
  | {
      /** Model output as it streams. */
      readonly type: 'agent_text';
      readonly t: number;
      readonly agent: string;
      readonly turn: string;
      readonly kind: 'text' | 'reasoning';
      readonly delta: string;
    }
  | {
      readonly type: 'agent_tool_call';
      readonly t: number;
      readonly agent: string;
      readonly turn: string;
      readonly id: string;
      readonly name: string;
      readonly params: unknown;
    }
  | {
      readonly type: 'agent_tool_result';
      readonly t: number;
      readonly agent: string;
      readonly turn: string;
      readonly id: string;
      readonly name: string;
      readonly result: string;
      readonly failed: boolean;
    }
  | {
      /** One model round finished. */
      readonly type: 'agent_usage';
      readonly t: number;
      readonly agent: string;
      readonly turn: string;
      readonly inputTokens: number;
      readonly outputTokens: number;
    }
  | {
      readonly type: 'agent_done';
      readonly t: number;
      readonly agent: string;
      readonly turn: string;
      readonly outcome: 'done' | 'interrupted' | 'failed';
      readonly ms: number;
      readonly error?: string | undefined;
    }
  | {
      /** One call to a speech service. */
      readonly type: 'speech';
      readonly t: number;
      readonly kind: 'stt' | 'tts';
      readonly ms: number;
      readonly ok: boolean;
    }
  | {
      /** A sentence started playing in a session. */
      readonly type: 'speaking';
      readonly t: number;
      readonly sessionId: string;
      readonly text: string;
    }
  | {
      /** Which model each agent runs on, at start and whenever it is changed. */
      readonly type: 'models';
      readonly t: number;
      readonly speaker: string;
      readonly worker: string;
    }
  | {
      /** A worker was stopped after going unused. One of the same name may be started later. */
      readonly type: 'agent_stopped';
      readonly t: number;
      readonly agent: string;
    }
  | {
      /** Who is in a session's voice call now: participant id to display name. */
      readonly type: 'presence';
      readonly t: number;
      readonly sessionId: string;
      readonly callers: Readonly<Record<string, string>>;
    }
  | {
      /** Captured audio that was dropped before the inbox (not speech, filler, or echo). */
      readonly type: 'noise';
      readonly t: number;
      readonly sessionId: string;
      readonly reason: string;
    };

/**
 * Where activity goes. Emitting is synchronous and never fails; with nothing provided it goes
 * nowhere, so instrumented code needs no observer to run.
 */
export const Activity = Context.Reference<{ readonly emit: (event: ActivityEvent) => void }>(
  '@chorus/core/Activity',
  { defaultValue: () => ({ emit: () => {} }) },
);

/** One request to the runtime's HTTP API, as a route sees it. */
export type ApiRequest = {
  readonly method: string;
  readonly url: URL;
  /** One request header, by lower-case name. */
  readonly header: (name: string) => string | undefined;
  /** The request body parsed as JSON; `{}` when there is none. */
  readonly json: () => Promise<unknown>;
};
export type ApiResponse = { readonly status: number; readonly body: unknown };
export type ApiRoute = (request: ApiRequest) => Promise<ApiResponse>;

/**
 * Routes that features add to the runtime's HTTP API (the one the console talks to), by exact
 * path. Whatever serves the API looks routes up here; a feature registers its own when it starts.
 */
export class ApiRoutes extends Context.Service<
  ApiRoutes,
  {
    readonly add: (path: string, route: ApiRoute) => void;
    readonly find: (path: string) => ApiRoute | undefined;
  }
>()('@chorus/core/ApiRoutes') {
  static readonly layer = Layer.sync(ApiRoutes, () => {
    const routes = new Map<string, ApiRoute>();
    return ApiRoutes.of({
      add: (path, route) => void routes.set(path, route),
      find: (path) => routes.get(path),
    });
  });
}

/** A secret as it is listed: never its value. */
export type SecretInfo = {
  /** The name it is asked for by, and the environment variable it is given as. */
  readonly name: string;
  readonly ownerId: string;
  readonly owner: string;
  /** Work asked for by people other than the owner may use it. */
  readonly shared: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastUsedAt: number | null;
  /** The session whose work last used it. */
  readonly lastUsedIn: string | null;
};

/** What asking for secrets by name gave: the values to put in a command's environment, or why not. */
export type SecretsTaken = {
  readonly env: Readonly<Record<string, string>>;
  /** One sentence per name that was not given. */
  readonly refused: ReadonlyArray<string>;
};

/**
 * The secret store, as the agents' side of the runtime uses it. Values are held by the runtime
 * and are given to one command's environment at a time; `scrub` takes them back out of
 * anything that is about to be shown to a model or a person. With nothing provided there are
 * no secrets and text passes through unchanged.
 */
export const Secrets = Context.Reference<{
  /** The secrets that exist, by name. */
  readonly list: () => ReadonlyArray<SecretInfo>;
  /**
   * The values of the named secrets, for work asked for by `askerId` (a console account's id,
   * when the host verified one) in `sessionId`. Records the use.
   */
  readonly take: (
    names: ReadonlyArray<string>,
    use: {
      readonly sessionId: string | undefined;
      readonly askerId: string | undefined;
      /** Accounts whose owners allowed their secrets for anyone's work in this conversation. */
      readonly allowedIds?: ReadonlySet<string> | undefined;
    },
  ) => SecretsTaken;
  /** `text` with every secret's value replaced by `[secret NAME]`, in plain and encoded forms. */
  readonly scrub: (text: string) => string;
}>('@chorus/core/Secrets', {
  defaultValue: () => ({
    list: () => [],
    take: (names) => ({
      env: {},
      refused: names.map((name) => `There is no secret named ${JSON.stringify(name)}.`),
    }),
    scrub: (text) => text,
  }),
});

/** The tools of the integrations service (Executor) a worker can call. */
export type IntegrationTool = 'skills' | 'search' | 'describe' | 'call' | 'execute';

/**
 * The integrations service, as the agents' side of the runtime uses it: the apps, accounts and
 * skills people keep in Executor, called with the connection of the person the work is for.
 * The runtime holds each person's connection; a worker never sees it. With nothing provided
 * there are no integrations.
 */
export const Integrations = Context.Reference<{
  /** Whether this deployment has the service at all. */
  readonly enabled: boolean;
  /**
   * Call one tool with the connection of the console account `accountId`. Never rejects:
   * `ok` is false with a sentence the worker can act on (the person has not connected, the
   * service did not answer, the tool reported an error).
   */
  readonly call: (
    tool: IntegrationTool,
    args: Record<string, unknown>,
    accountId: string | undefined,
  ) => Promise<{ readonly ok: boolean; readonly text: string }>;
}>('@chorus/core/Integrations', {
  defaultValue: () => ({
    enabled: false,
    call: async () => ({ ok: false, text: 'This deployment has no integrations service.' }),
  }),
});
