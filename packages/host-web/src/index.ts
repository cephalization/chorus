import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  Activity,
  Hooks,
  SessionMaker,
  SessionRecords,
  VoiceOutput,
  VoiceOutputError,
  type RoomContext,
  type SessionRef,
} from '@chorus/core';
import { Cause, Config, Context, Effect, Exit, Layer, Option, Queue, Scope, Stream } from 'effect';
import { WebSocketServer, type WebSocket } from 'ws';
import { oggOpusDurationMs } from './ogg.ts';
import {
  FRAME_CLIP,
  FRAME_PEER,
  MAIN_ROOM_NAME,
  MAIN_SESSION_ID,
  MAX_PACKET_BYTES,
  MAX_ATTACHMENTS,
  MAX_TEXT_LENGTH,
  type ClientMessage,
  type CreateSessionRequest,
  type CreateSessionResponse,
  type ServerMessage,
} from './protocol.ts';

export { oggOpusDurationMs } from './ogg.ts';
export * from './protocol.ts';

export const HOST = 'web';

/** One caller's place in a room's voice call. */
type Call = {
  readonly socket: WebSocket;
  readonly slot: number;
  muted: boolean;
  /** The utterance being spoken: packets go here until a pause ends it. */
  utterance?: {
    readonly packets: Queue.Queue<Uint8Array, Cause.Done>;
    timer: ReturnType<typeof setTimeout>;
  };
};

/** Someone with the session open: watching and typing (`sockets`), in its voice call, or both. */
/** Who a socket belongs to, as the address said. The console's server sets these from the account. */
type Who = { readonly name: string; readonly owner: boolean };

type Participant = {
  readonly name: string;
  /** The account that owns the deployment. */
  readonly owner: boolean;
  readonly sockets: Set<WebSocket>;
  call?: Call | undefined;
  /**
   * Counted as being here: their voice is in this room's call, or they have the room open and
   * their voice is in no other room's call. The hooks hear of a join and a leave as this changes.
   */
  attending: boolean;
};

type Room = {
  readonly ref: SessionRef;
  readonly participants: Map<string, Participant>;
  /** Hook calls for this room, one after another, so a join never overtakes the start. */
  queue: Promise<unknown>;
  playing: boolean;
  clips: number;
  slots: number;
  /** Lives as long as the room: work started by an utterance that should outlast it. */
  readonly scope: Scope.Closeable;
  idle?: ReturnType<typeof setTimeout> | undefined;
};

const send = (socket: WebSocket, message: ServerMessage) => {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
};

const sockets = (room: Room) =>
  [...room.participants.values()].flatMap((p) => [
    ...p.sockets,
    ...(p.call ? [p.call.socket] : []),
  ]);

const calls = (room: Room) =>
  [...room.participants.values()].flatMap((p) => (p.call ? [p.call] : []));

const attending = (room: Room) => [...room.participants.values()].filter((p) => p.attending);

const framed = (kind: number, bytes: Uint8Array, slot?: number) => {
  const head = slot === undefined ? 1 : 2;
  const out = new Uint8Array(head + bytes.length);
  out[0] = kind;
  if (slot !== undefined) out[1] = slot;
  out.set(bytes, head);
  return out;
};

/**
 * Where the agent's voice goes. With a voice call in progress, to the people in it. Otherwise
 * to someone who is alone in the room, on the socket they watch with. With several people in
 * the room and no call, to nobody: its words still reach everyone as text. Someone who only has
 * the room open while their voice is in another room's call is not counted, and hears nothing.
 */
const playTo = (room: Room, id: number, ms: number, ogg: Uint8Array) => {
  const inCall = calls(room);
  if (inCall.length) {
    const frame = framed(FRAME_CLIP, ogg);
    for (const { socket } of inCall) {
      send(socket, { type: 'clip', id, ms });
      if (socket.readyState === socket.OPEN) socket.send(frame, { binary: true });
    }
    return;
  }
  const here = attending(room);
  if (here.length !== 1) return;
  for (const socket of here[0]!.sockets) {
    send(socket, { type: 'clip', id, ms });
    if (socket.readyState === socket.OPEN) socket.send(ogg, { binary: true });
  }
};

const broadcast = (room: Room, message: ServerMessage) => {
  for (const socket of sockets(room)) send(socket, message);
};

/** How the server opens sessions for the agent, filled in when the server starts. */
type Maker = {
  create?: (title: string) => SessionRef;
  reopen?: (sessionId: string) => Promise<boolean>;
};
const makers = new WeakMap<Map<string, Room>, Maker>();

/** The live web sessions, shared by the output (which plays into them) and the server. */
export class WebRooms extends Context.Service<WebRooms, Map<string, Room>>()(
  '@chorus/host-web/WebRooms',
) {}

/**
 * Playback into web sessions: each clip is sent to whoever should hear it (see `playTo`), and
 * `play` resolves after the clip's own duration whether or not anyone did, so pacing and
 * interruption work as they do in a voice channel. A session this host does not own goes to the `VoiceOutput` underneath, when
 * there is one: `WebHost.output.pipe(Layer.provideMerge(DiscordHost.output))`.
 */
const output = Layer.effectContext(
  Effect.gen(function* () {
    const next = yield* Effect.serviceOption(VoiceOutput);
    const rooms = new Map<string, Room>();
    const maker: Maker = {};
    makers.set(rooms, maker);
    const gone = new VoiceOutputError({ reason: 'session ended' });
    return Context.make(WebRooms, rooms).pipe(
      Context.add(SessionMaker, {
        create: ({ title }) => Effect.sync(() => maker.create?.(title)),
        reopen: (sessionId) =>
          Effect.promise(async () => (await maker.reopen?.(sessionId)) ?? false),
      }),
      Context.add(
        VoiceOutput,
        VoiceOutput.of({
          play: (sessionId, ogg) =>
            Effect.suspend(() => {
              const room = rooms.get(sessionId);
              if (!room) {
                return Option.isSome(next) ? next.value.play(sessionId, ogg) : Effect.fail(gone);
              }
              return Effect.callback<void, VoiceOutputError>((resume) => {
                const ms = oggOpusDurationMs(ogg);
                playTo(room, ++room.clips, ms, ogg);
                room.playing = true;
                const timer = setTimeout(() => {
                  room.playing = false;
                  resume(Effect.void);
                }, ms);
                // Interruption (a typed line over the reply, a newer reply, the session ending).
                return Effect.sync(() => {
                  clearTimeout(timer);
                  room.playing = false;
                  broadcast(room, { type: 'stop' });
                });
              });
            }),
          stop: (sessionId) =>
            Effect.suspend(() => {
              const room = rooms.get(sessionId);
              if (!room) return Option.isSome(next) ? next.value.stop(sessionId) : Effect.void;
              return Effect.sync(() => broadcast(room, { type: 'stop' }));
            }),
          isPlaying: (sessionId) =>
            rooms.get(sessionId)?.playing ??
            (Option.isSome(next) ? next.value.isPlaying(sessionId) : false),
        }),
      ),
    );
  }),
);

const json = (res: ServerResponse, status: number, body: unknown) =>
  void res
    .writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    .end(JSON.stringify(body));

const readJson = async (req: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 16_384) throw new Error('body too large');
    chunks.push(chunk);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
};

const clean = (value: unknown, max: number, fallback: string) =>
  (typeof value === 'string' ? value : '')
    .replace(/\p{Cc}/gu, ' ')
    .trim()
    .slice(0, max) || fallback;

/**
 * Sessions that people create and join from a browser, on WEB_HOST_PORT (off when unset). A
 * session ends when everyone has left it for a while, and is opened again by whoever next
 * connects to it: it keeps its id, so the conversation continues in the same transcript. The
 * main room is a session that is opened when the host starts and never ends.
 * Opening a session is being in its room: typing, and hearing the agent while alone there.
 * Each room has one voice call, which anyone in the room can join: callers hear each other
 * and the agent, and what they say is transcribed like speech on any other host.
 * There is no authentication here: the console, which signs people in, is the only thing that
 * should reach this port, and it says who each socket belongs to.
 */
const server = Layer.effectDiscard(
  Effect.gen(function* () {
    const port = yield* Config.Int('WEB_HOST_PORT').pipe(Config.option);
    if (Option.isNone(port)) return;
    const idleMs = yield* Config.Int('WEB_SESSION_IDLE_MS').pipe(Config.withDefault(300_000));
    /** A caller who sends nothing for this long has finished their utterance. */
    const endSilenceMs = yield* Config.Int('VOICE_END_SILENCE_MS').pipe(Config.withDefault(700));
    const hooks = yield* Hooks;
    const records = yield* SessionRecords;
    const rooms = yield* WebRooms;
    const activity = yield* Activity;
    const services = yield* Effect.context<never>();
    const run = Effect.runPromiseWith(services);
    const fork = Effect.runForkWith(services);

    /** Run one hook for a room after the ones already queued; a failing hook is logged. */
    const enqueue = (
      room: Room,
      what: string,
      effect: Effect.Effect<void, unknown> | undefined,
    ) => {
      if (!effect) return room.queue;
      room.queue = room.queue.then(() =>
        run(
          effect.pipe(
            Effect.catchCause((cause) => Effect.logWarning(`web host ${what} failed`, cause)),
          ),
        ),
      );
      return room.queue;
    };

    const context = (room: Room) => (): Effect.Effect<RoomContext> =>
      Effect.sync(() => {
        const here = attending(room).length;
        return { occupantCount: here + 1, oneOnOne: here === 1 };
      });

    /** Tell every socket who is in the room and in its call, and whoever watches the runtime. */
    const announce = (room: Room) => {
      const voice = [...room.participants].flatMap(([id, p]) =>
        p.call ? [{ id, name: p.name, slot: p.call.slot, muted: p.call.muted }] : [],
      );
      broadcast(room, { type: 'room', people: attending(room).length, voice });
      activity.emit({
        type: 'presence',
        t: Date.now(),
        sessionId: room.ref.sessionId,
        callers: Object.fromEntries(voice.map((v) => [v.id, v.name])),
      });
    };

    /** The room a participant's voice is in, if any. */
    const voiceRoom = (participantId: string) =>
      [...rooms.values()].find((room) => room.participants.get(participantId)?.call);

    /**
     * Bring one participant's standing in one room up to date after a socket opened or closed
     * or their voice moved: tell the hooks when they arrive or leave, and forget them when
     * nothing of theirs is left here.
     */
    const settle = (room: Room, participantId: string) => {
      const p = room.participants.get(participantId);
      if (!p) return;
      const elsewhere = voiceRoom(participantId);
      const here =
        p.call !== undefined || (p.sockets.size > 0 && (!elsewhere || elsewhere === room));
      if (here !== p.attending) {
        p.attending = here;
        void enqueue(
          room,
          here ? 'participant join' : 'participant leave',
          (here ? hooks.onParticipantJoin : hooks.onParticipantLeave)?.({
            ...room.ref,
            participantId,
            displayName: p.name,
            owner: p.owner,
            isPresent: Effect.sync(() => room.participants.get(participantId)?.attending === true),
          }),
        );
      }
      if (p.sockets.size === 0 && !p.call) room.participants.delete(participantId);
      watchIdle(room);
      announce(room);
    };
    /** A participant's voice moved: every room they have open is brought up to date. */
    const settleEverywhere = (participantId: string) => {
      for (const room of rooms.values()) settle(room, participantId);
    };

    const endUtterance = (call: Call) => {
      const utterance = call.utterance;
      if (!utterance) return;
      call.utterance = undefined;
      clearTimeout(utterance.timer);
      Queue.endUnsafe(utterance.packets);
    };

    const end = (room: Room, reason: 'left' | 'shutdown') => {
      // The main room ends only with the host.
      if (room.ref.sessionId === MAIN_SESSION_ID && reason !== 'shutdown') return room.queue;
      if (!rooms.delete(room.ref.sessionId)) return room.queue;
      clearTimeout(room.idle);
      for (const call of calls(room)) endUtterance(call);
      for (const socket of sockets(room)) {
        send(socket, { type: 'ended', reason });
        socket.close(1000, 'session ended');
      }
      room.participants.clear();
      void run(Scope.close(room.scope, Exit.void));
      return enqueue(
        room,
        'session end',
        hooks.onSessionEnd?.({ ...room.ref, reason, connected: false }),
      );
    };

    /** An empty room ends by itself after a while, so abandoned sessions do not pile up. */
    const watchIdle = (room: Room) => {
      clearTimeout(room.idle);
      if (room.participants.size === 0 && room.ref.sessionId !== MAIN_SESSION_ID)
        room.idle = setTimeout(() => void end(room, 'left'), idleMs);
    };

    /** Start a room: a new session, or an earlier one opened again under the same id. */
    const open = (ref: SessionRef, resumed: boolean): Room => {
      const room: Room = {
        ref,
        participants: new Map(),
        queue: Promise.resolve(),
        playing: false,
        clips: 0,
        slots: 0,
        scope: Effect.runSync(Scope.make()),
      };
      rooms.set(ref.sessionId, room);
      void enqueue(
        room,
        'session start',
        hooks.onSessionStart?.(resumed ? { ...ref, resumed: true } : ref),
      );
      watchIdle(room);
      return room;
    };

    /**
     * The room of a web session that ended, started again with the same id so the conversation
     * continues in the same transcript. Undefined when there was no such web session.
     */
    const resume = async (sessionId: string): Promise<Room | undefined> => {
      const earlier = await run(records.find(sessionId));
      if (earlier?.host !== HOST) return undefined;
      // Two requests may have looked at once; the first to return made the room.
      return rooms.get(sessionId) ?? open({ ...earlier, sessionId }, true);
    };

    /** The participant's entry in a room, made the first time one of their sockets opens. */
    const arrive = (room: Room, participantId: string, who: Who): Participant => {
      let participant = room.participants.get(participantId);
      if (!participant) {
        participant = { name: who.name, owner: who.owner, sockets: new Set(), attending: false };
        room.participants.set(participantId, participant);
      }
      return participant;
    };

    const join = (room: Room, participantId: string, who: Who, socket: WebSocket) => {
      const present = arrive(room, participantId, who);
      present.sockets.add(socket);
      settle(room, participantId);

      socket.on('message', (data, isBinary) => {
        if (isBinary) return;
        let message: ClientMessage;
        try {
          message = JSON.parse((data as Buffer).toString('utf8')) as ClientMessage;
        } catch {
          return send(socket, { type: 'error', message: 'not JSON' });
        }
        if (message.type === 'interrupt') {
          return void enqueue(
            room,
            'interrupt',
            hooks.onInterrupt?.({ ...room.ref, participantId, displayName: present.name }),
          );
        }
        if (message.type !== 'text' || typeof message.text !== 'string') return;
        const text = message.text.trim().slice(0, MAX_TEXT_LENGTH);
        // Only images uploaded for this session are taken, whatever the message names.
        const own = new RegExp(
          `^/?files/${room.ref.sessionId}/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\\.(png|jpe?g|gif|webp)$`,
          'i',
        );
        const attachments = (Array.isArray(message.attachments) ? message.attachments : [])
          .filter((path): path is string => typeof path === 'string' && own.test(path))
          .slice(0, MAX_ATTACHMENTS)
          .map((path) => `/${path.replace(/^\/+/, '')}`);
        if (!text && attachments.length === 0) return;
        void enqueue(
          room,
          'text',
          hooks.onText?.({
            ...room.ref,
            context: context(room),
            speakerId: participantId,
            speakerName: present.name,
            speakerOwner: present.owner,
            text,
            ...(attachments.length ? { attachments } : {}),
          }),
        );
      });
      socket.on('close', () => {
        present.sockets.delete(socket);
        settle(room, participantId);
      });
      socket.on('error', () => socket.terminate());
    };

    /** One microphone packet: passed to the other callers, and added to the utterance. */
    const onPacket = (
      room: Room,
      participantId: string,
      present: Participant,
      call: Call,
      packet: Uint8Array,
    ) => {
      if (call.muted || packet.length === 0 || packet.length > MAX_PACKET_BYTES) return;
      const frame = framed(FRAME_PEER, packet, call.slot);
      for (const other of calls(room)) {
        if (other !== call && other.socket.readyState === other.socket.OPEN) {
          other.socket.send(frame, { binary: true });
        }
      }
      let utterance = call.utterance;
      if (!utterance) {
        const packets = Effect.runSync(Queue.unbounded<Uint8Array, Cause.Done>());
        utterance = call.utterance = { packets, timer: undefined as never };
        // Not queued behind the room's other hooks: an utterance lasts as long as it is spoken.
        fork(
          hooks
            .onVoiceStream({
              ...room.ref,
              context: context(room),
              scope: room.scope,
              leave: Effect.sync(() => void end(room, 'left')),
              speakerId: participantId,
              speakerName: present.name,
              speakerOwner: present.owner,
              packets: Stream.fromQueue(packets),
              format: { codec: 'opus', container: 'raw-packets', clockRate: 48000 },
            })
            .pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.void
                  : Effect.logWarning('web host voice stream failed', cause),
              ),
            ),
        );
      }
      Queue.offerUnsafe(utterance.packets, packet);
      clearTimeout(utterance.timer);
      utterance.timer = setTimeout(() => endUtterance(call), endSilenceMs);
    };

    /** Put a participant in the room's voice call. A second call from them replaces the first. */
    const joinCall = (room: Room, participantId: string, who: Who, socket: WebSocket) => {
      const present = arrive(room, participantId, who);
      const earlier = present.call;
      if (earlier) {
        endUtterance(earlier);
        earlier.socket.close(4000, 'joined from somewhere else');
      }
      // A person's voice is in one room at a time: a call of theirs in another room ends.
      for (const other of rooms.values()) {
        const there = other === room ? undefined : other.participants.get(participantId);
        if (!there?.call) continue;
        endUtterance(there.call);
        there.call.socket.close(4001, 'moved to another session');
        there.call = undefined;
      }
      const call: Call = { socket, slot: room.slots++ % 256, muted: false };
      present.call = call;
      settleEverywhere(participantId);

      socket.on('message', (data, isBinary) => {
        if (isBinary) {
          // Copied: the socket reuses the buffer it hands over.
          return onPacket(room, participantId, present, call, new Uint8Array(data as Buffer));
        }
        let message: ClientMessage;
        try {
          message = JSON.parse((data as Buffer).toString('utf8')) as ClientMessage;
        } catch {
          return;
        }
        if (message.type === 'mute') {
          call.muted = message.muted === true;
          if (call.muted) endUtterance(call);
          announce(room);
        } else if (message.type === 'interrupt') {
          void enqueue(
            room,
            'interrupt',
            hooks.onInterrupt?.({ ...room.ref, participantId, displayName: present.name }),
          );
        }
      });
      socket.on('close', () => {
        endUtterance(call);
        if (present.call === call) present.call = undefined;
        settleEverywhere(participantId);
      });
      socket.on('error', () => socket.terminate());
    };

    const handle = async (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://web');
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] !== 'api' || parts[1] !== 'web') return json(res, 404, { error: 'not found' });
      if (req.method === 'GET' && parts[2] === 'health') return json(res, 200, { ok: true });
      if (req.method !== 'POST' || parts[2] !== 'sessions') {
        return json(res, 404, { error: 'not found' });
      }
      if (parts.length === 3) {
        const body = (await readJson(req)) as CreateSessionRequest;
        const room = open(
          { sessionId: randomUUID(), host: HOST, roomId: clean(body.name, 60, 'Session') },
          false,
        );
        const created: CreateSessionResponse = {
          sessionId: room.ref.sessionId,
          roomId: room.ref.roomId,
        };
        return json(res, 201, created);
      }
      if (parts[4] === 'resume') {
        const resumed = rooms.get(parts[3] ?? '') ?? (await resume(parts[3] ?? ''));
        if (!resumed) return json(res, 404, { error: 'no such web session' });
        const answer: CreateSessionResponse = {
          sessionId: resumed.ref.sessionId,
          roomId: resumed.ref.roomId,
        };
        return json(res, 200, answer);
      }
      const room = rooms.get(parts[3] ?? '');
      if (!room) return json(res, 404, { error: 'no such live session' });
      if (parts[4] === 'end') {
        await end(room, 'left');
        return json(res, 200, { ok: true });
      }
      json(res, 404, { error: 'not found' });
    };

    const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    const http = createServer((req, res) => {
      handle(req, res).catch(() => {
        if (!res.headersSent) json(res, 400, { error: 'bad request' });
        else res.end();
      });
    });
    http.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://web');
      const match = /^\/api\/web\/sessions\/([^/]+)\/(socket|voice)$/.exec(url.pathname);
      const participantId = clean(url.searchParams.get('participant'), 80, '');
      const who: Who = {
        name: clean(url.searchParams.get('name'), 40, 'Guest'),
        owner: url.searchParams.get('owner') === '1',
      };
      // A session that ended is opened again by whoever connects to it.
      void (async () => (match ? (rooms.get(match[1]!) ?? (await resume(match[1]!))) : undefined))()
        .catch(() => undefined)
        .then((room) => {
          if (!room || !participantId) return void socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
          wss.handleUpgrade(req, socket, head, (ws) =>
            (match![2] === 'voice' ? joinCall : join)(room, participantId, who, ws),
          );
        });
    });

    // The agent opens sessions through these.
    const maker = makers.get(rooms);
    if (maker) {
      maker.create = (title) =>
        open({ sessionId: randomUUID(), host: HOST, roomId: clean(title, 60, 'Session') }, false)
          .ref;
      maker.reopen = async (sessionId) =>
        (rooms.get(sessionId) ?? (await resume(sessionId))) !== undefined;
    }
    // The main room: opened again if it was held before, made otherwise.
    yield* Effect.promise(async () => {
      if (!(await resume(MAIN_SESSION_ID).catch(() => undefined))) {
        open({ sessionId: MAIN_SESSION_ID, host: HOST, roomId: MAIN_ROOM_NAME }, false);
      }
    });

    yield* Effect.acquireRelease(
      Effect.callback<void>((resume) => {
        http.listen(port.value, '0.0.0.0', () => resume(Effect.void));
      }),
      () =>
        Effect.promise(async () => {
          await Promise.all([...rooms.values()].map((room) => end(room, 'shutdown')));
          wss.close();
          http.closeAllConnections();
          http.close();
        }),
    );
    yield* Effect.logInfo('web host listening', { port: port.value });
  }),
);

/** One line of a session's transcript, for the sockets of its room. */
export type TranscriptLine = {
  readonly sessionId: string;
  readonly t: number;
  readonly speaker: string;
  readonly text: string;
  readonly agent: boolean;
  readonly speakerId?: string | undefined;
  readonly typed?: true | undefined;
};

/**
 * Sends each line of `lines` to the room sockets of its session's room, when the room is open, so
 * that a client which does not follow the console's sync (a native app) can show the
 * transcript. Voice call sockets don't get them: a client has both, and would show each line
 * twice. Lines of sessions with no open room are dropped: the transcript keeps them.
 */
const transcript = <E, R>(lines: Stream.Stream<TranscriptLine, E, R>) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const rooms = yield* WebRooms;
      yield* Effect.forkScoped(
        lines.pipe(
          Stream.runForEach(({ sessionId, ...line }) =>
            Effect.sync(() => {
              const room = rooms.get(sessionId);
              if (!room) return;
              for (const participant of room.participants.values()) {
                for (const socket of participant.sockets) send(socket, { type: 'line', ...line });
              }
            }),
          ),
          Effect.catchCause((cause) => Effect.logWarning('web host transcript stopped', cause)),
        ),
      );
    }),
  );

/**
 * The browser as a voice host, in the same two layers as any host:
 *
 *   WebHost.output       provides VoiceOutput for web sessions (and passes others through)
 *   WebHost.layer        consumes Hooks; serves session creation and each participant's socket
 *   WebHost.transcript   sends a stream of transcript lines to the rooms they belong to
 */
export const WebHost = { output, layer: server, transcript };
