import type { ClientMessage, CreateSessionResponse, ServerMessage } from '@teno/host-web/protocol';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

/** Who this browser is in a session. Kept in the browser; there are no accounts. */
export type Identity = { readonly id: string; readonly name: string };

const KEY = 'teno-identity';
const listeners = new Set<() => void>();
let identity: Identity | undefined;

/**
 * `crypto.randomUUID` exists only on HTTPS and localhost. The console is also opened over
 * plain HTTP on a home network, where `getRandomValues` is what there is.
 */
const randomId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

const load = (): Identity => {
  if (identity) return identity;
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Identity | null;
    if (saved?.id && saved.name) return (identity = saved);
  } catch {
    // Storage is blocked: the identity lasts for this page.
  }
  return (identity = { id: `web-${randomId()}`, name: 'Guest' });
};

export const setName = (name: string) => {
  identity = { id: load().id, name: name.trim().slice(0, 40) || 'Guest' };
  try {
    localStorage.setItem(KEY, JSON.stringify(identity));
  } catch {
    // See above.
  }
  for (const l of listeners) l();
};

export const useIdentity = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, load);

/** How this listener hears replies. Each browser has its own; nothing is sent to the room. */
export type Listening = { readonly volume: number; readonly speed: number };
export const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

const LISTENING_KEY = 'teno-listening';
const listeningListeners = new Set<() => void>();
let listening: Listening | undefined;

const loadListening = (): Listening => {
  if (listening) return listening;
  try {
    const saved = JSON.parse(localStorage.getItem(LISTENING_KEY) ?? 'null') as Listening | null;
    if (saved && typeof saved.volume === 'number' && typeof saved.speed === 'number') {
      return (listening = {
        volume: Math.min(1, Math.max(0, saved.volume)),
        speed: SPEEDS.includes(saved.speed as (typeof SPEEDS)[number]) ? saved.speed : 1,
      });
    }
  } catch {
    // Storage is blocked: the defaults apply for this page.
  }
  return (listening = { volume: 1, speed: 1 });
};

/** Every session this browser is joined to has its own player. */
const players = new Set<{ retune: () => void }>();

/**
 * Plays one session's clips one after another, at this listener's volume and speed (pitch is
 * kept). While it is not audible, clips that arrive are dropped and nothing plays.
 */
const makePlayer = () => {
  const queue: string[] = [];
  let current: HTMLAudioElement | undefined;
  let audible = true;
  const apply = (el: HTMLAudioElement) => {
    const { volume, speed } = loadListening();
    el.volume = volume;
    el.playbackRate = speed;
    el.preservesPitch = true;
  };
  const next = () => {
    const url = queue.shift();
    if (!url) return void (current = undefined);
    const el = new Audio(url);
    current = el;
    apply(el);
    const done = () => {
      URL.revokeObjectURL(url);
      if (current === el) next();
    };
    el.onended = done;
    el.onerror = done;
    el.play().catch(done);
  };
  const stop = () => {
    for (const url of queue.splice(0)) URL.revokeObjectURL(url);
    current?.pause();
    current = undefined;
  };
  return {
    play: (bytes: ArrayBuffer) => {
      if (!audible) return;
      queue.push(URL.createObjectURL(new Blob([bytes], { type: 'audio/ogg; codecs=opus' })));
      if (!current) next();
    },
    stop,
    setAudible: (next: boolean) => {
      audible = next;
      if (!next) stop();
    },
    retune: () => {
      if (current) apply(current);
    },
  };
};

/**
 * Browsers only start audio after a click. A muted, empty play inside the click that joins a
 * session is what lets later clips start by themselves.
 */
export const unlockAudio = () => void new Audio().play().catch(() => {});

export const setListening = (next: Partial<Listening>) => {
  listening = { ...loadListening(), ...next };
  try {
    localStorage.setItem(LISTENING_KEY, JSON.stringify(listening));
  } catch {
    // See above.
  }
  for (const player of players) player.retune();
  for (const l of listeningListeners) l();
};

export const useListening = () =>
  useSyncExternalStore((listener) => {
    listeningListeners.add(listener);
    return () => void listeningListeners.delete(listener);
  }, loadListening);

export const createSession = async (name: string): Promise<CreateSessionResponse> => {
  const res = await fetch('/api/web/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) {
    throw new Error(
      res.status === 502
        ? 'The runtime is not accepting browser sessions. Check that it is running with WEB_HOST_PORT set.'
        : `Could not create the session (HTTP ${res.status}).`,
    );
  }
  return (await res.json()) as CreateSessionResponse;
};

/** Open an ended web session again under the same id. */
export const resumeSession = async (sessionId: string): Promise<void> => {
  const res = await fetch(`/api/web/sessions/${encodeURIComponent(sessionId)}/resume`, {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(
      res.status === 404
        ? 'The runtime has no record of this session, so it cannot be opened again.'
        : `Could not open the session again (HTTP ${res.status}).`,
    );
  }
};

export const endSession = (sessionId: string) =>
  fetch(`/api/web/sessions/${encodeURIComponent(sessionId)}/end`, { method: 'POST' });

/** Sessions to join as soon as their page opens: the ones this browser just created. */
const joinOnOpen = new Set<string>();
export const joinWhenOpened = (sessionId: string) => void joinOnOpen.add(sessionId);
export const takeJoinWhenOpened = (sessionId: string) => joinOnOpen.delete(sessionId);

export type RoomState = 'idle' | 'connecting' | 'joined' | 'lost';

/**
 * This browser's place in one web session: a socket that carries typed lines up and the
 * agent's audio down. The audio is played only while `audible` is true. Everything shown on the page (the transcript, who is in the room) still
 * comes from the synced database, exactly as it does for someone only watching.
 */
export const useRoom = (sessionId: string, who: Identity, joined: boolean, audible: boolean) => {
  const [state, setState] = useState<RoomState>('idle');
  const socket = useRef<WebSocket | undefined>(undefined);
  const player = useRef<ReturnType<typeof makePlayer>>(undefined);
  const audio = (player.current ??= makePlayer());

  useEffect(() => {
    players.add(audio);
    return () => void players.delete(audio);
  }, [audio]);
  // Replies are heard only while this session is the one on screen.
  useEffect(() => audio.setAudible(audible), [audio, audible]);

  useEffect(() => {
    if (!joined) return setState('idle');
    setState('connecting');
    const url = new URL(`/api/web/sessions/${encodeURIComponent(sessionId)}/socket`, location.href);
    url.protocol = url.protocol.replace('http', 'ws');
    url.searchParams.set('participant', who.id);
    url.searchParams.set('name', who.name);
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    socket.current = ws;
    ws.onopen = () => setState('joined');
    ws.onmessage = (event) => {
      if (typeof event.data !== 'string') return audio.play(event.data as ArrayBuffer);
      const message = JSON.parse(event.data) as ServerMessage;
      if (message.type === 'stop' || message.type === 'ended') audio.stop();
    };
    ws.onclose = () => {
      if (socket.current === ws) setState('lost');
    };
    return () => {
      socket.current = undefined;
      ws.onclose = null;
      ws.close();
      audio.stop();
    };
  }, [sessionId, who.id, who.name, joined]);

  const post = (message: ClientMessage) => {
    const ws = socket.current;
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(message));
    return true;
  };
  const send = useCallback((text: string) => post({ type: 'text', text }), []);
  /** Stop the reply for everyone in the room. Local playback stops without waiting. */
  const interrupt = useCallback(() => {
    audio.stop();
    post({ type: 'interrupt' });
  }, []);

  return { state, send, interrupt };
};
