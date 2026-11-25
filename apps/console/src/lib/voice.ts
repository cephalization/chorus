/**
 * This browser's voice. There is at most one call, in one session, and it belongs to the page
 * and not to a tab: it carries on while other tabs of the workspace are in front. The
 * microphone is opened once, when voice is first joined, and stays open until voice is left;
 * moving to another session's call only changes the connection the packets go over.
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

/** The microphone and its encoder: opened once, kept while this browser is in voice. */
type Media = {
  readonly context: AudioContext;
  /** Where encoded packets go: the current call's connection, when there is one. */
  out: ((packet: ArrayBuffer) => void) | undefined;
  readonly close: () => void;
};
/** One session's call: the connection, the agent's clips, and the other callers' audio. */
type Link = {
  readonly sessionId: string;
  readonly close: () => void;
  readonly post: (m: ClientMessage) => void;
};
let media: Media | undefined;
let link: Link | undefined;
/** Bumped by every join, move and leave, so one that finishes late knows it was superseded. */
let attempt = 0;

const rms = (frame: Float32Array) => {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i]! * frame[i]!;
  return Math.sqrt(sum / frame.length);
};

const undoAll = (undo: Array<() => void>) => {
  for (const step of undo.splice(0).reverse()) {
    try {
      step();
    } catch {
      // Closing twice, or closing what never opened.
    }
  }
};

/**
 * While this browser is in voice, the screen is kept on: a phone that dims and locks stops the
 * microphone and the call with it. The lock is given up by the browser whenever the page is
 * hidden, so it is asked for again when the page is back.
 */
type Lock = { release: () => Promise<void> };
let screenLock: Lock | undefined;
const holdScreen = async () => {
  const wakeLock = (navigator as { wakeLock?: { request: (type: 'screen') => Promise<Lock> } })
    .wakeLock;
  if (!wakeLock || screenLock || document.visibilityState !== 'visible') return;
  try {
    screenLock = await wakeLock.request('screen');
  } catch {
    // Refused (low battery, or the page is not in front): the call carries on without it.
  }
};
const releaseScreen = () => {
  void screenLock?.release().catch(() => {});
  screenLock = undefined;
};
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    // The browser dropped the lock while the page was hidden.
    screenLock = undefined;
    if (state.status !== 'idle') void holdScreen();
  });
}

/** Leave voice altogether: the call ends and the microphone is released. */
export const leaveCall = () => {
  attempt++;
  link?.close();
  link = undefined;
  media?.close();
  media = undefined;
  releaseScreen();
  set({ ...IDLE, error: state.error });
};

export const setMuted = (muted: boolean) => {
  link?.post({ type: 'mute', muted });
  set({ muted, selfSpeaking: muted ? false : state.selfSpeaking });
};

const fail = (mine: number, error: string) => {
  if (mine !== attempt) return;
  link?.close();
  link = undefined;
  media?.close();
  media = undefined;
  releaseScreen();
  set({ ...IDLE, error });
};

/** Open the microphone and start encoding it. */
const openMedia = async (mine: number): Promise<Media | undefined> => {
  const undo: Array<() => void> = [];
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    },
  });
  undo.push(() => stream.getTracks().forEach((track) => track.stop()));
  if (mine !== attempt) {
    undoAll(undo);
    return undefined;
  }

  const context = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
  undo.push(() => void context.close());
  await context.resume();
  const module = URL.createObjectURL(new Blob([CAPTURE], { type: 'text/javascript' }));
  await context.audioWorklet.addModule(module).finally(() => URL.revokeObjectURL(module));
  if (mine !== attempt) {
    undoAll(undo);
    return undefined;
  }

  const opened: Media = { context, out: undefined, close: () => undoAll(undo) };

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
      const out = opened.out;
      if (sending > 0 && !state.muted && out) {
        for (const earlier of lead.splice(0)) out(earlier);
        out(packet);
      } else {
        lead.push(packet);
        if (lead.length > LEAD_FRAMES) lead.shift();
      }
    },
    error: (error) => fail(attempt, `The microphone could not be encoded: ${error.message}`),
  });
  undo.push(() => {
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
    // Speech is told from the room's background by level: loud for two frames starts sending.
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
  const source = context.createMediaStreamSource(stream);
  source.connect(capture);
  undo.push(() => {
    capture.port.onmessage = null;
    source.disconnect();
  });
  return opened;
};

/** Connect the open microphone to one session's call. */
const openLink = async (mine: number, sessionId: string, on: Media): Promise<Link | undefined> => {
  const undo: Array<() => void> = [];
  const { context } = on;
  const url = new URL(
    at(`/api/web/sessions/${encodeURIComponent(sessionId)}/voice`),
    location.href,
  );
  url.protocol = url.protocol.replace('http', 'ws');
  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  undo.push(() => {
    socket.onclose = null;
    socket.close();
  });

  const agent = makePlayer();
  undo.push(agent.stop);
  // The other callers, by slot: each has a decoder, and audio scheduled just ahead of now.
  const heard = new Map<
    number,
    { decoder: AudioDecoder; next: number; at: number; quiet?: ReturnType<typeof setTimeout> }
  >();
  undo.push(() => {
    for (const peer of heard.values()) {
      clearTimeout(peer.quiet);
      if (peer.decoder.state !== 'closed') peer.decoder.close();
    }
    set({ speaking: new Set() });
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
        // A little behind real time, so that packets arriving unevenly still play evenly.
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
  const close = () => {
    if (on.out === send) on.out = undefined;
    undoAll(undo);
  };
  const send = (packet: ArrayBuffer) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(packet);
  };
  socket.onmessage = (event) => {
    if (typeof event.data === 'string') {
      const message = JSON.parse(event.data) as ServerMessage;
      if (message.type === 'stop') agent.stop();
      else if (message.type === 'room') setRoomInfo(sessionId, message);
      else if (message.type === 'ended') fail(mine, 'The session ended.');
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
      mine,
      event.code === 4000
        ? 'You joined this call from another window.'
        : event.code === 4001
          ? 'Your voice moved to another session in another window.'
          : 'The voice connection was lost.',
    );
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error('The voice connection could not be opened.'));
  });
  if (mine !== attempt) {
    close();
    return undefined;
  }
  on.out = send;
  return {
    sessionId,
    close,
    post: (message) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    },
  };
};

/**
 * Put this browser's voice in a session's call. The first time, it asks for the microphone, so
 * call it from a click. When voice is already somewhere else it moves: the microphone stays
 * open and only the connection changes, so there is no prompt and no gap to speak of.
 */
export const joinCall = async (sessionId: string): Promise<void> => {
  if (link?.sessionId === sessionId && state.status === 'joined') return;
  const mine = ++attempt;
  const unsupported = voiceSupport();
  if (unsupported) return set({ error: unsupported });
  const muted = media ? state.muted : false;
  // The call being left is closed first: a person's voice is in one room at a time.
  link?.close();
  link = undefined;
  set({ sessionId, status: 'connecting', error: undefined, muted, speaking: new Set() });
  try {
    media ??= await openMedia(mine);
    if (!media || mine !== attempt) return;
    const next = await openLink(mine, sessionId, media);
    if (!next || mine !== attempt) return;
    link = next;
    if (muted) next.post({ type: 'mute', muted: true });
    set({ status: 'joined' });
    void holdScreen();
  } catch (error) {
    const denied = error instanceof DOMException && error.name === 'NotAllowedError';
    fail(
      mine,
      denied
        ? 'The browser did not allow the microphone. Allow it for this site and join again.'
        : error instanceof Error
          ? error.message
          : String(error),
    );
  }
};

/** Stop the agent's reply from the call (the same as the Stop button in the room). */
export const interruptFromCall = () => link?.post({ type: 'interrupt' });
