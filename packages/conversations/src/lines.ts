import type { ConversationEvent } from './inbox.ts';

/** One line of a conversation as the people in it heard or read it. */
export type SpokenLine = {
  readonly sessionId: string;
  readonly t: number;
  readonly speaker: string;
  readonly text: string;
  /** The agent's line; otherwise a person's. */
  readonly agent: boolean;
  readonly speakerId?: string | undefined;
  readonly typed?: true | undefined;
};

/**
 * The line an event adds to what was said in the room: a person's utterance or what the agent
 * said aloud. Lines moved or copied in from another conversation were said there, not here, and
 * everything else (joins, work, files shown) is not a line.
 */
export const spokenLine = (
  conversationId: string,
  event: ConversationEvent,
  agentName: string,
): SpokenLine | undefined => {
  if (event.type === 'utterance') {
    if (event.movedFrom || event.copiedFrom) return undefined;
    return {
      sessionId: conversationId,
      t: event.t,
      speaker: event.speaker,
      text: event.text,
      agent: false,
      speakerId: event.speakerId,
      ...(event.typed ? { typed: true as const } : {}),
    };
  }
  if (event.type === 'said') {
    if (event.movedFrom) return undefined;
    return {
      sessionId: conversationId,
      t: event.t,
      speaker: agentName,
      text: event.text,
      agent: true,
    };
  }
  return undefined;
};
