import { VoiceOutput, VoiceOutputError } from '@chorus/core';
import { Context, Effect, Layer } from 'effect';
import type { VoiceLink } from './voice.ts';

/** Live voice links by session id, registered by Sessions for exactly a session's lifetime. */
export class Playback extends Context.Service<
  Playback,
  {
    readonly register: (sessionId: string, link: VoiceLink) => Effect.Effect<void>;
    readonly unregister: (sessionId: string) => Effect.Effect<void>;
  }
>()('@chorus/host-discord/Playback') {
  /** Provides both the registry (for Sessions) and VoiceOutput (for features). */
  static readonly layer = Layer.effectContext(
    Effect.sync(() => {
      const links = new Map<string, VoiceLink>();
      const playback = Playback.of({
        register: (sessionId, link) => Effect.sync(() => void links.set(sessionId, link)),
        unregister: (sessionId) =>
          Effect.sync(() => {
            links.get(sessionId)?.stop();
            links.delete(sessionId);
          }),
      });
      const output = VoiceOutput.of({
        play: (sessionId, ogg) =>
          Effect.suspend(() => {
            const link = links.get(sessionId);
            if (!link) return Effect.fail(new VoiceOutputError({ reason: 'session ended' }));
            return Effect.callback<void, VoiceOutputError>((resume) => {
              link.play(ogg).then(
                () => resume(Effect.void),
                (e: unknown) => resume(Effect.fail(new VoiceOutputError({ reason: String(e) }))),
              );
              // Interruption (barge-in, a newer reply, leave) stops the clip right away.
              return Effect.sync(() => link.stop());
            });
          }),
        stop: (sessionId) => Effect.sync(() => links.get(sessionId)?.stop()),
        isPlaying: (sessionId) => links.get(sessionId)?.isPlaying() ?? false,
      });
      return Context.make(Playback, playback).pipe(Context.add(VoiceOutput, output));
    }),
  );
}
