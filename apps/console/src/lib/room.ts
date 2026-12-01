import type {
  ClientMessage,
  CreateSessionResponse,
  ServerMessage,
} from '@chorus/host-web/protocol';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useUser } from './auth.ts';
import { at } from './base.ts';
import { setRoomInfo } from './voice.ts';

/** Who this person is in a session: their account. The server sets it, not this page. */
export type Identity = { readonly id: string; readonly name: string };

export const useIdentity = (): Identity => {
  const user = useUser();
  return useMemo(() => ({ id: user.id, name: user.name }), [user.id, user.name]);
};

/** How this listener hears replies. Each browser has its own; nothing is sent to the room. */
export type Listening = { readonly volume: number; readonly speed: number };
export const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

const LISTENING_KEY = 'chorus-listening';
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
 * kept). While it is not audible, clips that arrive are dropped and nothing plays; `onMissed`
 * is told of each one.
 */
export const makePlayer = (onMissed?: () => void) => {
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
      if (!audible) return onMissed?.();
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
  const res = await fetch(at('/api/web/sessions'), {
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
  const res = await fetch(at(`/api/web/sessions/${encodeURIComponent(sessionId)}/resume`), {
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
  fetch(at(`/api/web/sessions/${encodeURIComponent(sessionId)}/end`), { method: 'POST' });

/**
 * Type one line into a session from outside its tab: a socket opened for that line. It
 * resolves once the line is sent (false when the session could not be reached) and stays
 * open a few seconds more, so that a caller who then opens the session's tab is not recorded
 * as leaving and joining again.
 */
export const sayOnce = (sessionId: string, text: string) =>
  new Promise<boolean>((resolve) => {
    const url = new URL(
      at(`/api/web/sessions/${encodeURIComponent(sessionId)}/socket`),
      location.href,
    );
    url.protocol = url.protocol.replace('http', 'ws');
    const ws = new WebSocket(url);
    const giveUp = setTimeout(() => ws.close(), 10_000);
    ws.onopen = () => {
      clearTimeout(giveUp);
      const message: ClientMessage = { type: 'text', text };
      ws.send(JSON.stringify(message));
      resolve(true);
      setTimeout(() => ws.close(), 4000);
    };
    // Closed before it opened: the session could not be reached. After that, a no-op.
    ws.onclose = () => {
      clearTimeout(giveUp);
      resolve(false);
    };
  });

export type RoomState = 'idle' | 'connecting' | 'joined' | 'lost';

/**
 * Being in one web session's room, for as long as its tab is open: a socket that carries typed
 * lines up and, while this person is alone in the room, the agent's audio down. That audio is
 * played only while `audible` is true, and one session is audible at a time: `missed` says
 * that a reply came while this one was not. Everything shown on the page (the transcript, who is
 * in the room) still comes from the synced database, exactly as it does for an ended session.
 */
export const useRoom = (sessionId: string, who: Identity, open: boolean, audible: boolean) => {
  const [state, setState] = useState<RoomState>('idle');
  const socket = useRef<WebSocket | undefined>(undefined);
  const [missed, setMissed] = useState(false);
  const player = useRef<ReturnType<typeof makePlayer>>(undefined);
  const audio = (player.current ??= makePlayer(() => setMissed(true)));

  useEffect(() => {
    players.add(audio);
    return () => void players.delete(audio);
  }, [audio]);
  // Replies are heard only while this session is the one in use.
  useEffect(() => {
    audio.setAudible(audible);
    if (audible) setMissed(false);
  }, [audio, audible]);

  useEffect(() => {
    if (!open) return setState('idle');
    let closed = false;
    let ws: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      setState('connecting');
      const url = new URL(
        at(`/api/web/sessions/${encodeURIComponent(sessionId)}/socket`),
        location.href,
      );
      url.protocol = url.protocol.replace('http', 'ws');
      const next = new WebSocket(url);
      next.binaryType = 'arraybuffer';
      ws = socket.current = next;
      next.onopen = () => setState('joined');
      next.onmessage = (event) => {
        if (typeof event.data !== 'string') return audio.play(event.data as ArrayBuffer);
        const message = JSON.parse(event.data) as ServerMessage;
        if (message.type === 'stop' || message.type === 'ended') audio.stop();
        if (message.type === 'room') setRoomInfo(sessionId, message);
      };
      next.onclose = () => {
        if (closed) return;
        setState('lost');
        // A dropped connection (a phone waking up, a redeploy) is opened again.
        retry = setTimeout(connect, 2000);
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      socket.current = undefined;
      ws?.close();
      audio.stop();
      setRoomInfo(sessionId, undefined);
    };
  }, [sessionId, who.id, open]);

  const post = (message: ClientMessage) => {
    const ws = socket.current;
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(message));
    return true;
  };
  const send = useCallback(
    (text: string, attachments: ReadonlyArray<string> = []) =>
      post({ type: 'text', text, ...(attachments.length ? { attachments } : {}) }),
    [],
  );
  /** Stop the reply for everyone in the room. Local playback stops without waiting. */
  const interrupt = useCallback(() => {
    audio.stop();
    post({ type: 'interrupt' });
  }, []);

  return { state, send, interrupt, missed };
};
