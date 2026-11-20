/**
 * What a browser and the web host say to each other. Types only, shared with the console.
 *
 *   POST /api/web/sessions            { name }        -> { sessionId, roomId }
 *   POST /api/web/sessions/:id/end                    -> { ok: true }
 *   WS   /api/web/sessions/:id/socket?participant=&name=
 *
 * On the socket, text frames are JSON messages. Each `clip` message is followed by one binary
 * frame: that clip's Ogg Opus bytes.
 */
export type CreateSessionRequest = { readonly name?: string | undefined };
export type CreateSessionResponse = { readonly sessionId: string; readonly roomId: string };

export type ClientMessage =
  /** A typed line, handled like an utterance that needs no transcription. */
  | { readonly type: 'text'; readonly text: string }
  /** Stop the agent's speech now and drop the replies it has queued. */
  | { readonly type: 'interrupt' };

export type ServerMessage =
  /** The agent's next sentence. Its audio is the binary frame that follows. */
  | { readonly type: 'clip'; readonly id: number; readonly ms: number }
  /** Stop playback now and discard queued clips (the agent was interrupted). */
  | { readonly type: 'stop' }
  | { readonly type: 'ended'; readonly reason: string }
  | { readonly type: 'error'; readonly message: string };

export const MAX_TEXT_LENGTH = 2000;
