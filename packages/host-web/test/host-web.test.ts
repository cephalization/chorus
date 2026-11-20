import { Hooks, SessionRecords, VoiceOutput, type Handlers } from '@teno/core';
import { ConfigProvider, Effect, Layer } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { WebSocket } from 'ws';
import { WebHost, oggOpusDurationMs, type ServerMessage } from '../src/index.ts';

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
    const record: Partial<Handlers> = {
      onSessionStart: (s) =>
        Effect.sync(
          () => void events.push(`${s.resumed ? 'resume' : 'start'} ${s.host} ${s.roomId}`),
        ),
      onParticipantJoin: (p) => Effect.sync(() => void events.push(`join ${p.displayName}`)),
      onParticipantLeave: (p) => Effect.sync(() => void events.push(`leave ${p.displayName}`)),
      onSessionEnd: (s) => Effect.sync(() => void events.push(`end ${s.reason}`)),
      onInterrupt: (i) => Effect.sync(() => void events.push(`interrupt ${i.displayName}`)),
      onText: (t) =>
        Effect.gen(function* () {
          const room = yield* t.context();
          events.push(`text ${t.speakerName}: ${t.text} (oneOnOne=${room.oneOnOne})`);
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
          `${base.replace('http', 'ws')}/sessions/${sessionId}/socket?participant=p1&name=Sam`,
        );
        socket.on('message', (data, isBinary) =>
          received.push(
            isBinary
              ? { binary: (data as Buffer).length }
              : (JSON.parse((data as Buffer).toString('utf8')) as ServerMessage),
          ),
        );
        yield* Effect.promise(() => new Promise((resolve) => socket.once('open', resolve)));
        socket.send(JSON.stringify({ type: 'text', text: '  hello there  ' }));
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
    expect(events).toEqual([
      'start web Lounge',
      'join Sam',
      'text Sam: hello there (oneOnOne=true)',
      'interrupt Sam',
      'end left',
      'resume web Lounge',
      'join Sam',
      'end shutdown',
    ]);
  });
});
