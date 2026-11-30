/**
 * What a browser and the web host say to each other. Types only, shared with the console.
 *
 *   POST /api/web/sessions            { name }        -> { sessionId, roomId }
 *   POST /api/web/sessions/:id/end                    -> { ok: true }
 *   POST /api/web/sessions/:id/resume                 -> { sessionId, roomId }
 *   WS   /api/web/sessions/:id/socket?participant=&name=    being in the room: typing, watching
 *   WS   /api/web/sessions/:id/voice?participant=&name=     being in the room's voice call
 *
 * Having either socket open is having the room open. A person is counted as being there when
 * their voice is in its call, or when they have it open and their voice is in no other room's
 * call. Opening a socket for a session that ended opens the session again. On both sockets,
 * text frames are JSON messages.
 *
 * Room socket: each `clip` message is followed by one binary frame, that clip's Ogg Opus bytes.
 * Every room socket (not the voice call's) gets each line of the transcript as a `line` message,
 * for clients that do not follow the console's sync (the console shows it from there).
 * Clips are only sent here to someone who is alone in the room; with more people in it, the
 * agent's voice goes to the voice call.
 *
 * Voice socket, upwards: each binary frame is one raw Opus packet of the caller's microphone
 * (48 kHz, mono, 20 ms). Frames are only sent while the caller is speaking; a pause ends the
 * utterance. Downwards, the first byte of a binary frame says what it is:
 *
 *   0x01  the agent's clip announced by the `clip` message before it; Ogg Opus bytes follow
 *   0x02  another caller's packet; the second byte is their slot, a raw Opus packet follows
 */
/**
 * The main room: the one session that is always open. People land in it, and work asked for
 * in it gets a session of its own.
 */
export const MAIN_SESSION_ID = 'main';
export const MAIN_ROOM_NAME = 'Main room';

export type CreateSessionRequest = { readonly name?: string | undefined };
export type CreateSessionResponse = { readonly sessionId: string; readonly roomId: string };

export type ClientMessage =
  /**
   * A typed line, handled like an utterance that needs no transcription. `attachments` are images uploaded first to `files/<sessionId>/` through the
   * file API (png, jpeg, gif or webp; at most 6), sent with the line; `text` may then be empty.
   */
  | {
      readonly type: 'text';
      readonly text: string;
      readonly attachments?: ReadonlyArray<string> | undefined;
    }
  /** Stop the agent's speech now and drop the replies it has queued. */
  | { readonly type: 'interrupt' }
  /** Voice socket only: the caller muted or unmuted their microphone. */
  | { readonly type: 'mute'; readonly muted: boolean };

/** Someone in a room's voice call. `slot` tags their packets on the way to the other callers. */
export type VoiceCaller = {
  readonly id: string;
  readonly name: string;
  readonly slot: number;
  readonly muted: boolean;
};

export type ServerMessage =
  /** The agent's next sentence. Its audio is the binary frame that follows. */
  | { readonly type: 'clip'; readonly id: number; readonly ms: number }
  /** Stop playback now and discard queued clips (the agent was interrupted). */
  | { readonly type: 'stop' }
  /** Who is here, sent to every socket whenever it changes. */
  | {
      readonly type: 'room';
      /** People with the session open, in the call or not. */
      readonly people: number;
      readonly voice: ReadonlyArray<VoiceCaller>;
    }
  /** One line of the session's transcript: something a person said or typed, or the agent said. */
  | {
      readonly type: 'line';
      readonly t: number;
      readonly speaker: string;
      readonly text: string;
      /** The agent's line; otherwise a person's. */
      readonly agent: boolean;
      /** Who said it, for a person's line. */
      readonly speakerId?: string | undefined;
      /** Typed rather than spoken. */
      readonly typed?: true | undefined;
    }
  | { readonly type: 'ended'; readonly reason: string }
  | { readonly type: 'error'; readonly message: string };

export const MAX_TEXT_LENGTH = 2000;
/** Images one typed line can carry. */
export const MAX_ATTACHMENTS = 6;

/** First byte of a binary frame sent down a voice socket. */
export const FRAME_CLIP = 0x01;
export const FRAME_PEER = 0x02;
/** Larger packets than this are not speech at these settings and are dropped. */
export const MAX_PACKET_BYTES = 1500;
