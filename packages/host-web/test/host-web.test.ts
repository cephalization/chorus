import { Hooks, SessionRecords, VoiceOutput, type Handlers } from '@chorus/core';
import { ConfigProvider, Effect, Layer, Queue, Stream } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { WebSocket } from 'ws';
import {
  FRAME_CLIP,
  MAIN_SESSION_ID,
  WebHost,
  oggOpusDurationMs,
  type ServerMessage,
  type TranscriptLine,
} from '../src/index.ts';

/** A minimal Ogg page: header with the given granule position, no packets. */
const page = (granule: bigint, first = false) => {
  const out = new Uint8Array(first ? 47 : 27);
  out.set([0x4f, 0x67, 0x67, 0x53]);
  new DataView(out.buffer).setBigInt64(6, granule, true);
  if (first) {
    out[26] = 1;
    out[27] = 19;
    out.set(new TextEncoder().encode('OpusHead'), 28);
    new DataView(out.buffer).setUint16(38, 312, true);
  }
  return out;
};
const clip = (samples: number) => {
  const a = page(0n, true);
  const b = page(BigInt(samples));
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
};

const port = 18_000 + Math.floor(Math.random() * 1000);
const base = `http://127.0.0.1:${port}/api/web`;

describe('oggOpusDurationMs', () => {
  it('reads the last granule position and subtracts the pre-skip', () => {
    expect(oggOpusDurationMs(clip(48_312))).toBeCloseTo(1000);
    expect(oggOpusDurationMs(new Uint8Array(40))).toBe(0);
  });
});

describe('WebHost', () => {
  it('turns a browser session into host events and plays clips to its sockets', async () => {
    const events: string[] = [];
    const other: string[] = [];
    /** What the host said about who owns the deployment. */
    const owners: string[] = [];
    const record: Partial<Handlers> = {
      onSessionStart: (s) =>
        Effect.sync(
          () => void events.push(`${s.resumed ? 'resume' : 'start'} ${s.host} ${s.roomId}`),
        ),
      onParticipantJoin: (p) =>
        Effect.sync(() => {
          events.push(`join ${p.displayName}`);
          owners.push(`join ${p.displayName} ${p.owner}`);
        }),
      onParticipantLeave: (p) => Effect.sync(() => void events.push(`leave ${p.displayName}`)),
      onSessionEnd: (s) => Effect.sync(() => void events.push(`end ${s.reason}`)),
      onInterrupt: (i) => Effect.sync(() => void events.push(`interrupt ${i.displayName}`)),
      onText: (t) =>
        Effect.gen(function* () {
          const room = yield* t.context();
          // Attachments are under the session's own folder, whose name differs each run.
          const images = (t.attachments ?? []).map((path) => path.replace(/^\/files\/[^/]+/, ''));
          events.push(
            `text ${t.speakerName}: ${t.text} (oneOnOne=${room.oneOnOne})${images.length ? ` [${images.join(' ')}]` : ''}`,
          );
          owners.push(`text ${t.speakerName} ${t.speakerOwner}`);
        }),
    };
    const Underneath = Layer.succeed(
      VoiceOutput,
      VoiceOutput.of({
        play: (id) => Effect.sync(() => void other.push(id)),
        stop: () => Effect.void,
        isPlaying: () => false,
      }),
    );
    const stack = WebHost.layer.pipe(
      Layer.provideMerge(WebHost.output.pipe(Layer.provideMerge(Underneath))),
      Layer.provide(Hooks.layer(record)),
      // The record of earlier sessions: the one made below, and one held on another host.
      Layer.provide(
        Layer.succeed(SessionRecords, {
          find: (sessionId) =>
            Effect.succeed(
              sessionId === 'discord-session'
                ? { sessionId, host: 'discord', roomId: 'voice' }
                : events.includes('start web Lounge')
                  ? { sessionId, host: 'web', roomId: 'Lounge' }
                  : undefined,
            ),
        }),
      ),
      Layer.provide(
        Layer.succeed(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnvRecord({ WEB_HOST_PORT: String(port) }),
        ),
      ),
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const voice = yield* VoiceOutput;
        const { sessionId } = yield* Effect.promise(async () => {
          const res = await fetch(`${base}/sessions`, {
            method: 'POST',
            body: JSON.stringify({ name: 'Lounge' }),
          });
          return (await res.json()) as { sessionId: string };
        });
        const received: Array<ServerMessage | { binary: number }> = [];
        const socket = new WebSocket(
          `${base.replace('http', 'ws')}/sessions/${sessionId}/socket?participant=p1&name=Sam&owner=1`,
        );
        socket.on('message', (data, isBinary) => {
          const message = isBinary
            ? { binary: (data as Buffer).length }
            : (JSON.parse((data as Buffer).toString('utf8')) as ServerMessage);
          // Who is in the room is covered by the voice call test below.
          if (!('type' in message) || message.type !== 'room') received.push(message);
        });
        yield* Effect.promise(() => new Promise((resolve) => socket.once('open', resolve)));
        socket.send(JSON.stringify({ type: 'text', text: '  hello there  ' }));
        // Images with no words are a line; only this session's own images are taken.
        socket.send(
          JSON.stringify({
            type: 'text',
            text: '',
            attachments: [
              `files/${sessionId}/shot-1.png`,
              'files/another-session/shot.png',
              `files/${sessionId}/../../conversations/main.jsonl`,
              `files/${sessionId}/notes.txt`,
              `/files/${sessionId}/shot-2.JPG`,
            ],
          }),
        );
        socket.send(JSON.stringify({ type: 'text', text: '', attachments: ['files/x/y.png'] }));
        socket.send(JSON.stringify({ type: 'interrupt' }));
        yield* Effect.sleep('80 millis');

        // A web session's clip goes to its sockets and takes as long as the clip is.
        const audio = clip(4800 + 312);
        const began = Date.now();
        yield* voice.play(sessionId, audio);
        expect(Date.now() - began).toBeGreaterThanOrEqual(95);
        // Any other session falls through to the output underneath.
        yield* voice.play('discord-session', audio);
        yield* Effect.sleep('30 millis');
        expect(received).toEqual([{ type: 'clip', id: 1, ms: 100 }, { binary: audio.length }]);
        expect(other).toEqual(['discord-session']);
        // The address said this participant is the owner; the console's server decides that.
        expect(owners.slice(0, 2)).toEqual(['join Sam true', 'text Sam true']);

        yield* Effect.promise(() => fetch(`${base}/sessions/${sessionId}/end`, { method: 'POST' }));
        yield* Effect.sleep('30 millis');
        expect(received.at(-1)).toEqual({ type: 'ended', reason: 'left' });
        const again = yield* Effect.result(voice.play(sessionId, audio));
        expect(again._tag === 'Success' && other).toEqual(['discord-session', sessionId]);

        // An ended web session opens again under the same id; another host's session does not.
        const resume = (id: string) =>
          Effect.promise(() => fetch(`${base}/sessions/${id}/resume`, { method: 'POST' }));
        expect((yield* resume('discord-session')).status).toBe(404);
        const reopened = yield* resume(sessionId);
        expect(yield* Effect.promise(() => reopened.json())).toEqual({
          sessionId,
          roomId: 'Lounge',
        });
        expect((yield* resume(sessionId)).status).toBe(200);
        const back = new WebSocket(
          `${base.replace('http', 'ws')}/sessions/${sessionId}/socket?participant=p1&name=Sam`,
        );
        yield* Effect.promise(() => new Promise((resolve) => back.once('open', resolve)));
        yield* Effect.sleep('30 millis');
      }).pipe(Effect.provide(stack), Effect.scoped),
    );
    // The main room is opened with the host and ends only with it.
    expect(events).toEqual([
      'start web Main room',
      'start web Lounge',
      'join Sam',
      'text Sam: hello there (oneOnOne=true)',
      'text Sam:  (oneOnOne=true) [/shot-1.png /shot-2.JPG]',
      'interrupt Sam',
      'end left',
      'resume web Lounge',
      'join Sam',
      'end shutdown',
      'end shutdown',
    ]);
  });

  it('runs a voice call: callers hear each other and the agent, and their speech becomes utterances', async () => {
    const callPort = port + 1;
    const callBase = `http://127.0.0.1:${callPort}/api/web`;
    const utterances: Array<{ speaker: string; packets: number[]; oneOnOne: boolean }> = [];
    const record: Partial<Handlers> = {
      onVoiceStream: (input) =>
        Effect.gen(function* () {
          const packets = yield* Stream.runCollect(input.packets);
          const room = yield* input.context();
          utterances.push({
            speaker: input.speakerName,
            packets: [...packets].map((p) => p[0]!),
            oneOnOne: room.oneOnOne,
          });
        }),
    };
    const stack = WebHost.layer.pipe(
      Layer.provideMerge(WebHost.output),
      Layer.provide(Hooks.layer(record)),
      Layer.provide(
        Layer.succeed(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnvRecord({
            WEB_HOST_PORT: String(callPort),
            VOICE_END_SILENCE_MS: '60',
          }),
        ),
      ),
    );
    type Seen =
      | ServerMessage
      | { clip: number }
      | { peer: number; packet: number[] }
      | { ogg: number };
    const open = (sessionId: string, kind: 'socket' | 'voice', id: string, name: string) =>
      Effect.promise(
        () =>
          new Promise<{ socket: WebSocket; seen: Seen[] }>((resolve) => {
            const seen: Seen[] = [];
            const socket = new WebSocket(
              `${callBase.replace('http', 'ws')}/sessions/${sessionId}/${kind}?participant=${id}&name=${name}`,
            );
            socket.on('message', (data, isBinary) => {
              const bytes = data as Buffer;
              if (!isBinary) return seen.push(JSON.parse(bytes.toString('utf8')) as ServerMessage);
              if (kind === 'socket') return seen.push({ ogg: bytes.length });
              seen.push(
                bytes[0] === FRAME_CLIP
                  ? { clip: bytes.length - 1 }
                  : { peer: bytes[1]!, packet: [...bytes.subarray(2)] },
              );
            });
            socket.once('open', () => resolve({ socket, seen }));
          }),
      );
    const audible = (seen: Seen[]) => seen.filter((m) => 'clip' in m || 'ogg' in m);

    await Effect.runPromise(
      Effect.gen(function* () {
        const voice = yield* VoiceOutput;
        const { sessionId } = yield* Effect.promise(async () => {
          const res = await fetch(`${callBase}/sessions`, { method: 'POST', body: '{}' });
          return (await res.json()) as { sessionId: string };
        });
        const audio = clip(480 + 312);

        // Alone in the room and not in a call: the agent is heard on the room socket.
        const sam = yield* open(sessionId, 'socket', 'p1', 'Sam');
        yield* voice.play(sessionId, audio);
        expect(audible(sam.seen)).toEqual([{ ogg: audio.length }]);

        // Two people and no call: nobody hears it.
        const ada = yield* open(sessionId, 'socket', 'p2', 'Ada');
        yield* voice.play(sessionId, audio);
        expect(audible(sam.seen)).toHaveLength(1);
        expect(audible(ada.seen)).toEqual([]);

        // With a call in progress, the people in it hear it and nobody else does.
        const samCall = yield* open(sessionId, 'voice', 'p1', 'Sam');
        const adaCall = yield* open(sessionId, 'voice', 'p2', 'Ada');
        const bo = yield* open(sessionId, 'socket', 'p3', 'Bo');
        yield* Effect.sleep('30 millis');
        yield* voice.play(sessionId, audio);
        expect(audible(samCall.seen)).toEqual([{ clip: audio.length }]);
        expect(audible(adaCall.seen)).toEqual([{ clip: audio.length }]);
        expect(audible(sam.seen)).toHaveLength(1);
        expect(audible(bo.seen)).toEqual([]);
        expect(bo.seen.at(-1)).toEqual({
          type: 'room',
          people: 3,
          voice: [
            { id: 'p1', name: 'Sam', slot: 0, muted: false },
            { id: 'p2', name: 'Ada', slot: 1, muted: false },
          ],
        });

        // Sam's packets reach Ada tagged with his slot, and a pause ends his utterance.
        samCall.socket.send(new Uint8Array([1, 9]), { binary: true });
        samCall.socket.send(new Uint8Array([2, 9]), { binary: true });
        yield* Effect.sleep('150 millis');
        samCall.socket.send(new Uint8Array([3, 9]), { binary: true });
        // A muted caller is neither relayed nor transcribed.
        adaCall.socket.send(JSON.stringify({ type: 'mute', muted: true }));
        adaCall.socket.send(new Uint8Array([7]), { binary: true });
        yield* Effect.sleep('150 millis');
        expect(adaCall.seen.filter((m) => 'peer' in m)).toEqual([
          { peer: 0, packet: [1, 9] },
          { peer: 0, packet: [2, 9] },
          { peer: 0, packet: [3, 9] },
        ]);
        expect(samCall.seen.filter((m) => 'peer' in m)).toEqual([]);
        expect(utterances).toEqual([
          { speaker: 'Sam', packets: [1, 2], oneOnOne: false },
          { speaker: 'Sam', packets: [3], oneOnOne: false },
        ]);

        // Leaving the call while the room stays open keeps Sam in the room.
        samCall.socket.close();
        yield* Effect.sleep('30 millis');
        expect(bo.seen.at(-1)).toMatchObject({ type: 'room', people: 3, voice: [{ id: 'p2' }] });
      }).pipe(Effect.provide(stack), Effect.scoped),
    );
  });

  it('sends transcript lines to the room sockets of their room, not the voice call', async () => {
    const linePort = port + 2;
    const lineBase = `ws://127.0.0.1:${linePort}/api/web`;
    const lines = Effect.runSync(Queue.unbounded<TranscriptLine>());
    const stack = Layer.mergeAll(WebHost.layer, WebHost.transcript(Stream.fromQueue(lines))).pipe(
      Layer.provideMerge(WebHost.output),
      Layer.provide(Hooks.layer({})),
      Layer.provide(
        Layer.succeed(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnvRecord({ WEB_HOST_PORT: String(linePort) }),
        ),
      ),
    );
    const open = (kind: 'socket' | 'voice') =>
      Effect.promise(
        () =>
          new Promise<ServerMessage[]>((resolve) => {
            const seen: ServerMessage[] = [];
            const socket = new WebSocket(
              `${lineBase}/sessions/${MAIN_SESSION_ID}/${kind}?participant=p1&name=Sam`,
            );
            socket.on('message', (data, isBinary) => {
              if (isBinary) return;
              const message = JSON.parse((data as Buffer).toString('utf8')) as ServerMessage;
              if (message.type === 'line') seen.push(message);
            });
            socket.once('open', () => resolve(seen));
          }),
      );

    await Effect.runPromise(
      Effect.gen(function* () {
        const room = yield* open('socket');
        const call = yield* open('voice');
        const said: TranscriptLine = {
          sessionId: MAIN_SESSION_ID,
          t: 1,
          speaker: 'Coral',
          text: 'Hello.',
          agent: true,
        };
        yield* Queue.offer(lines, { ...said, sessionId: 'somewhere-else', text: 'Not here.' });
        yield* Queue.offer(lines, said);
        yield* Effect.sleep('50 millis');
        const line = { type: 'line', t: 1, speaker: 'Coral', text: 'Hello.', agent: true };
        expect(room).toEqual([line]);
        // A client has both sockets; the call's getting it too would show each line twice.
        expect(call).toEqual([]);
      }).pipe(Effect.provide(stack), Effect.scoped),
    );
  });
});
