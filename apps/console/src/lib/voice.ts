/**
 * This browser's voice call. There is at most one, in one session, and it belongs to the page
 * and not to a tab: it carries on while other tabs of the workspace are in front.
 *
 * Up:   microphone -> 20 ms frames -> Opus (WebCodecs) -> the session's voice socket, sent only
 *       while the caller is speaking. A pause in the packets is what ends an utterance.
 * Down: other callers' Opus packets, decoded and played as they arrive; and the agent's clips.
 */
import {
  FRAME_CLIP,
  FRAME_PEER,
  type ClientMessage,
  type ServerMessage,
  type VoiceCaller,
} from '@chorus/host-web/protocol';
import { useSyncExternalStore } from 'react';
import { at } from './base.ts';
import { makePlayer } from './room.ts';

export type CallState = {
  /** The session the call is in, while joining or joined. */
  readonly sessionId: string | undefined;
  readonly status: 'idle' | 'connecting' | 'joined';
  readonly muted: boolean;
  /** Why the last attempt to join or stay in a call failed. */
  readonly error: string | undefined;
  /** Slots of the callers heard in the last moment, and whether this microphone is picking up speech. */
  readonly speaking: ReadonlySet<number>;
  readonly selfSpeaking: boolean;
};

const IDLE: CallState = {
  sessionId: undefined,
  status: 'idle',
  muted: false,
  error: undefined,
  speaking: new Set(),
  selfSpeaking: false,
};

let state = IDLE;
const listeners = new Set<() => void>();
const set = (next: Partial<CallState>) => {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
};

export const useCall = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => state,
  );

/** Who is in each open session's room and call, as the server last said. */
export type RoomInfo = { readonly people: number; readonly voice: ReadonlyArray<VoiceCaller> };
const rooms = new Map<string, RoomInfo>();
const roomListeners = new Set<() => void>();
const NOBODY: RoomInfo = { people: 0, voice: [] };
export const setRoomInfo = (sessionId: string, info: RoomInfo | undefined) => {
  if (info) rooms.set(sessionId, info);
  else rooms.delete(sessionId);
  for (const listener of roomListeners) listener();
};
export const useRoomInfo = (sessionId: string) =>
  useSyncExternalStore(
    (listener) => {
      roomListeners.add(listener);
      return () => void roomListeners.delete(listener);
    },
    () => rooms.get(sessionId) ?? NOBODY,
  );

/** Voice needs a microphone (HTTPS or localhost only) and WebCodecs audio. */
export const voiceSupport = (): string | undefined => {
  if (!window.isSecureContext) {
    return 'Voice needs HTTPS (or localhost): browsers only give a page the microphone there.';
  }
  if (!navigator.mediaDevices?.getUserMedia) return 'This browser has no microphone access.';
  if (
    !('AudioEncoder' in window) ||
    !('AudioDecoder' in window) ||
    !('AudioWorkletNode' in window)
  ) {
    return 'This browser cannot encode voice (it lacks WebCodecs audio). Use a current Chrome, Edge, Firefox or Safari.';
  }
  return undefined;
};

const RATE = 48_000;
const FRAME = 960; // 20 ms
/** Frames kept from just before speech was detected, so the first syllable is not lost. */
const LEAD_FRAMES = 10;
/** Frames sent after the level drops, so a short pause does not split a word. */
const TRAIL_FRAMES = 15;

/** Collects the microphone into 20 ms frames on the audio thread. */
const CAPTURE = `
class ChorusCapture extends AudioWorkletProcessor {
  constructor() { super(); this.frame = new Float32Array(${FRAME}); this.filled = 0; }
  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (!input) return true;
    let at = 0;
    while (at < input.length) {
      const take = Math.min(${FRAME} - this.filled, input.length - at);
      this.frame.set(input.subarray(at, at + take), this.filled);
      this.filled += take; at += take;
      if (this.filled === ${FRAME}) { this.port.postMessage(this.frame.slice()); this.filled = 0; }
    }
    return true;
  }
}
registerProcessor('chorus-capture', ChorusCapture);
`;

type Live = {
  readonly sessionId: string;
  readonly close: () => void;
  readonly post: (m: ClientMessage) => void;
};
let live: Live | undefined;
/** Bumped by every join and leave, so a join that finishes late knows it was superseded. */
let attempt = 0;

const rms = (frame: Float32Array) => {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i]! * frame[i]!;
  return Math.sqrt(sum / frame.length);
};

export const leaveCall = () => {
  attempt++;
  live?.close();
  live = undefined;
  set({ ...IDLE, error: state.error });
};

export const setMuted = (muted: boolean) => {
  live?.post({ type: 'mute', muted });
  set({ muted, selfSpeaking: muted ? false : state.selfSpeaking });
};

/** Join a session's voice call, leaving any other. Call it from a click: it asks for the microphone. */
export const joinCall = async (sessionId: string): Promise<void> => {
  leaveCall();
  const mine = ++attempt;
  const unsupported = voiceSupport();
  if (unsupported) return set({ error: unsupported });
  set({ sessionId, status: 'connecting', error: undefined, muted: false });

  const cleanup: Array<() => void> = [];
  const close = () => {
    for (const undo of cleanup.splice(0).reverse()) {
      try {
        undo();
      } catch {
        // Already closed.
      }
    }
  };
  const fail = (error: string) => {
    close();
    if (mine !== attempt) return;
    live = undefined;
    set({ ...IDLE, error });
  };

  try {
    const media = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
    cleanup.push(() => media.getTracks().forEach((track) => track.stop()));
    if (mine !== attempt) return close();

    const context = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
    cleanup.push(() => void context.close());
    await context.resume();
    const module = URL.createObjectURL(new Blob([CAPTURE], { type: 'text/javascript' }));
    await context.audioWorklet.addModule(module).finally(() => URL.revokeObjectURL(module));
    if (mine !== attempt) return close();

    const url = new URL(
      at(`/api/web/sessions/${encodeURIComponent(sessionId)}/voice`),
      location.href,
    );
    url.protocol = url.protocol.replace('http', 'ws');
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    cleanup.push(() => {
      socket.onclose = null;
      socket.close();
    });

    // --- down: the agent's clips, and the other callers ---
    const agent = makePlayer();
    cleanup.push(agent.stop);
    const heard = new Map<
      number,
      { decoder: AudioDecoder; next: number; at: number; quiet?: ReturnType<typeof setTimeout> }
    >();
    cleanup.push(() => {
      for (const peer of heard.values()) {
        clearTimeout(peer.quiet);
        if (peer.decoder.state !== 'closed') peer.decoder.close();
      }
    });
    const markSpeaking = (slot: number, on: boolean) => {
      if (state.speaking.has(slot) === on) return;
      const speaking = new Set(state.speaking);
      if (on) speaking.add(slot);
      else speaking.delete(slot);
      set({ speaking });
    };
    const peerOf = (slot: number) => {
      let peer = heard.get(slot);
      if (peer && peer.decoder.state !== 'closed') return peer;
      const decoder = new AudioDecoder({
        output: (data) => {
          const buffer = context.createBuffer(1, data.numberOfFrames, data.sampleRate);
          data.copyTo(buffer.getChannelData(0), { planeIndex: 0, format: 'f32-planar' });
          data.close();
          const source = context.createBufferSource();
          source.buffer = buffer;
          source.connect(context.destination);
          const entry = heard.get(slot);
          if (!entry) return;
          // Packets are played 80 ms behind their arrival so uneven delivery does not leave
          // gaps; a queue that has grown past half a second is cut back to that.
          const now = context.currentTime;
          if (entry.next < now + 0.02 || entry.next > now + 0.5) entry.next = now + 0.08;
          source.start(entry.next);
          entry.next += buffer.duration;
        },
        error: () => {},
      });
      decoder.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: 1 });
      peer = { decoder, next: 0, at: 0 };
      heard.set(slot, peer);
      return peer;
    };
    socket.onmessage = (event) => {
      if (typeof event.data === 'string') {
        const message = JSON.parse(event.data) as ServerMessage;
        if (message.type === 'stop') agent.stop();
        else if (message.type === 'room') setRoomInfo(sessionId, message);
        else if (message.type === 'ended') fail('The session ended.');
        return;
      }
      const bytes = new Uint8Array(event.data as ArrayBuffer);
      if (bytes[0] === FRAME_CLIP) return agent.play(bytes.slice(1).buffer);
      if (bytes[0] !== FRAME_PEER || bytes.length < 3) return;
      const slot = bytes[1]!;
      const peer = peerOf(slot);
      peer.at += 20_000;
      peer.decoder.decode(
        new EncodedAudioChunk({ type: 'key', timestamp: peer.at, data: bytes.subarray(2) }),
      );
      markSpeaking(slot, true);
      clearTimeout(peer.quiet);
      peer.quiet = setTimeout(() => markSpeaking(slot, false), 400);
    };
    socket.onclose = (event) =>
      fail(
        event.code === 4000
          ? 'You joined this call from another window.'
          : 'The voice connection was lost.',
      );
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => reject(new Error('The voice connection could not be opened.'));
    });
    if (mine !== attempt) return close();

    // --- up: the microphone ---
    /** Packets from just before speech began, oldest first. */
    const lead: ArrayBuffer[] = [];
    let sending = 0; // frames still to send after the last loud one
    let loud = 0; // consecutive loud frames
    let floor = 0.004; // the room's background level, followed slowly
    let time = 0;
    const encoder = new AudioEncoder({
      output: (chunk) => {
        const packet = new ArrayBuffer(chunk.byteLength);
        chunk.copyTo(packet);
        if (sending > 0 && !state.muted && socket.readyState === WebSocket.OPEN) {
          for (const earlier of lead.splice(0)) socket.send(earlier);
          socket.send(packet);
        } else {
          lead.push(packet);
          if (lead.length > LEAD_FRAMES) lead.shift();
        }
      },
      error: (error) => fail(`The microphone could not be encoded: ${error.message}`),
    });
    cleanup.push(() => {
      if (encoder.state !== 'closed') encoder.close();
    });
    encoder.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: 1, bitrate: 32_000 });

    const capture = new AudioWorkletNode(context, 'chorus-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 1,
    });
    capture.port.onmessage = (event: MessageEvent<Float32Array<ArrayBuffer>>) => {
      const frame = event.data;
      // Speech is a level well above the background, held for two frames in a row.
      const level = rms(frame);
      const isLoud = level > Math.max(0.012, floor * 3);
      if (!isLoud) floor = floor * 0.98 + level * 0.02;
      loud = isLoud ? loud + 1 : 0;
      if (loud >= 2) sending = TRAIL_FRAMES;
      else if (sending > 0) sending--;
      const speaking = sending > 0 && !state.muted;
      if (speaking !== state.selfSpeaking) set({ selfSpeaking: speaking });
      if (encoder.state !== 'configured') return;
      const data = new AudioData({
        format: 'f32',
        sampleRate: RATE,
        numberOfFrames: frame.length,
        numberOfChannels: 1,
        timestamp: time,
        data: frame,
      });
      time += 20_000;
      encoder.encode(data);
      data.close();
    };
    const source = context.createMediaStreamSource(media);
    source.connect(capture);
    cleanup.push(() => {
      capture.port.onmessage = null;
      source.disconnect();
    });

    live = {
      sessionId,
      close,
      post: (message) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
      },
    };
    set({ status: 'joined' });
  } catch (error) {
    const denied = error instanceof DOMException && error.name === 'NotAllowedError';
    fail(
      denied
        ? 'The browser did not allow the microphone. Allow it for this site and join again.'
        : error instanceof Error
          ? error.message
          : String(error),
    );
  }
};

/** Stop the agent's reply from the call (the same as the Stop button in the room). */
export const interruptFromCall = () => live?.post({ type: 'interrupt' });
