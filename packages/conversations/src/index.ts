import { Hooks, compose } from '@teno/core';
import { Effect, Layer } from 'effect';
import { Floor } from './floor.ts';
import { Listener } from './listener.ts';
import { Speaker } from './speaker.ts';

export * from './config.ts';
export * from './floor.ts';
export * from './inbox.ts';
export * from './listener.ts';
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
).pipe(Layer.provideMerge(Speaker.layer), Layer.provide(Floor.layer));
