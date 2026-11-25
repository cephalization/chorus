import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  Hooks,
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
  MAX_PACKET_BYTES,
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
 * the room and no call, to nobody: its words still reach everyone as text.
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
  if (room.participants.size !== 1) return;
  for (const socket of sockets(room)) {
    send(socket, { type: 'clip', id, ms });
    if (socket.readyState === socket.OPEN) socket.send(ogg, { binary: true });
  }
};

const broadcast = (room: Room, message: ServerMessage) => {
  for (const socket of sockets(room)) send(socket, message);
};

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
    const gone = new VoiceOutputError({ reason: 'session ended' });
    return Context.make(WebRooms, rooms).pipe(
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
 * session ends when everyone has left it for a while, and can be opened again afterwards: it
 * keeps its id, so the conversation continues in the same transcript.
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
      Effect.sync(() => ({
        occupantCount: room.participants.size + 1,
        oneOnOne: room.participants.size === 1,
      }));

    /** Tell every socket who is in the room and in its call. */
    const announce = (room: Room) =>
      broadcast(room, {
        type: 'room',
        people: room.participants.size,
        voice: [...room.participants].flatMap(([id, p]) =>
          p.call ? [{ id, name: p.name, slot: p.call.slot, muted: p.call.muted }] : [],
        ),
      });

    const endUtterance = (call: Call) => {
      const utterance = call.utterance;
      if (!utterance) return;
      call.utterance = undefined;
      clearTimeout(utterance.timer);
      Queue.endUnsafe(utterance.packets);
    };

    const end = (room: Room, reason: 'left' | 'shutdown') => {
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
      if (room.participants.size === 0)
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

    /** The participant, announced to the hooks the first time one of their sockets opens. */
    const arrive = (room: Room, participantId: string, who: Who): Participant => {
      const { name } = who;
      let participant = room.participants.get(participantId);
      if (!participant) {
        participant = { name, owner: who.owner, sockets: new Set() };
        room.participants.set(participantId, participant);
        void enqueue(
          room,
          'participant join',
          hooks.onParticipantJoin?.({
            ...room.ref,
            participantId,
            displayName: name,
            owner: who.owner,
            isPresent: Effect.sync(() => room.participants.has(participantId)),
          }),
        );
      }
      watchIdle(room);
      return participant;
    };

    /** Called when one of a participant's sockets closes: they have left once none remain. */
    const depart = (room: Room, participantId: string, participant: Participant) => {
      if (room.participants.get(participantId) !== participant) return;
      if (participant.sockets.size === 0 && !participant.call) {
        room.participants.delete(participantId);
        void enqueue(
          room,
          'participant leave',
          hooks.onParticipantLeave?.({
            ...room.ref,
            participantId,
            displayName: participant.name,
            isPresent: Effect.succeed(false),
          }),
        );
        watchIdle(room);
      }
      announce(room);
    };

    const join = (room: Room, participantId: string, who: Who, socket: WebSocket) => {
      const present = arrive(room, participantId, who);
      present.sockets.add(socket);
      announce(room);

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
        if (!text) return;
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
          }),
        );
      });
      socket.on('close', () => {
        present.sockets.delete(socket);
        depart(room, participantId, present);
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
      const call: Call = { socket, slot: room.slots++ % 256, muted: false };
      present.call = call;
      announce(room);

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
        depart(room, participantId, present);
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
          { sessionId: randomUUID(), host: HOST, roomId: clean(body.name, 60, 'Console room') },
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
      const room = match ? rooms.get(match[1]!) : undefined;
      const participantId = clean(url.searchParams.get('participant'), 80, '');
      if (!room || !participantId) {
        socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
        return;
      }
      const who: Who = {
        name: clean(url.searchParams.get('name'), 40, 'Guest'),
        owner: url.searchParams.get('owner') === '1',
      };
      wss.handleUpgrade(req, socket, head, (ws) =>
        (match![2] === 'voice' ? joinCall : join)(room, participantId, who, ws),
      );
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

/**
 * The browser as a voice host, in the same two layers as any host:
 *
 *   WebHost.output   provides VoiceOutput for web sessions (and passes others through)
 *   WebHost.layer    consumes Hooks; serves session creation and each participant's socket
 */
export const WebHost = { output, layer: server };
