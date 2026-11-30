import { Hooks, SessionRecords, compose } from '@chorus/core';
import { Effect, Layer } from 'effect';
import { Floor } from './floor.ts';
import { Inbox } from './inbox.ts';
import { Listener } from './listener.ts';
import { SessionRepoRoute } from './repo.ts';
import { Speaker } from './speaker.ts';

export * from './config.ts';
export * from './floor.ts';
export * from './inbox.ts';
export * from './lines.ts';
export * from './listener.ts';
export * from './repo.ts';
export * from './speaker.ts';
export * from './text.ts';

/**
 * Speech input and output for any host: provides `Hooks` (speech in → the conversation inbox) and
 * `Speaker` (text out → speech in a session). What happens in between is up to the agents.
 * Requires SpeechToText, TextToSpeech, Inbox and the host's VoiceOutput.
 */
export const ConversationsLive = Layer.effect(
  Hooks,
  Effect.map(Listener, (h) => Hooks.of(compose(h))),
).pipe(
  Layer.provideMerge(Speaker.layer),
  Layer.provide(Floor.layer),
  Layer.merge(SessionRepoRoute),
  Layer.merge(
    // Earlier sessions are found by the first event of their conversation, under the title
    // they were given last.
    Layer.effect(
      SessionRecords,
      Effect.map(Inbox, (inbox) => ({
        find: (sessionId: string) =>
          inbox.read(sessionId).pipe(
            Effect.map((events) => {
              const first = events.find((e) => e.type === 'session_started');
              const titled = events.findLast((e) => e.type === 'session_titled');
              return (
                first && {
                  sessionId,
                  host: first.host,
                  roomId: titled?.title ?? first.roomId,
                  spaceId: first.spaceId,
                }
              );
            }),
            Effect.orElseSucceed(() => undefined),
          ),
      })),
    ),
  ),
);
