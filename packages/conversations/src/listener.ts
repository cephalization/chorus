import { Activity, type Handlers, type VoiceInput } from '@chorus/core';
import { SpeechToText, muxOggOpus, opusPacketSamples } from '@chorus/speech';
import { Cause, Effect, Stream } from 'effect';
import { conversationConfig } from './config.ts';
import { Floor } from './floor.ts';
import { Inbox, type ConversationEvent } from './inbox.ts';
import { Speaker } from './speaker.ts';
import { echoRatio, hasWords, isFiller, isSilenceFrame } from './text.ts';

/**
 * Speech input, as host handlers: each speaker's utterance → Ogg Opus → STT → one
 * `utterance` line in the conversation's inbox. A typed line becomes the same event without
 * the transcription step. Session and participant changes are recorded alongside. Noise that isn't speech never reaches the inbox.
 */
export const Listener = Effect.gen(function* () {
  const cfg = yield* conversationConfig;
  const stt = yield* SpeechToText;
  const inbox = yield* Inbox;
  const floor = yield* Floor;
  const speaker = yield* Speaker;
  const activity = yield* Activity;
  // Captured so spans don't depend on the caller's tracer (hosts run without one).
  const tracer = yield* Effect.tracer;

  const logFailure = (what: string) =>
    Effect.catchCause((cause: Cause.Cause<unknown>) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning(`${what} failed`, Cause.squash(cause)),
    );

  const record = (sessionId: string, event: ConversationEvent) =>
    inbox.append(sessionId, event).pipe(logFailure(`inbox ${event.type}`));

  const transcribe = (
    { sessionId, speakerId, speakerName, speakerOwner, context }: VoiceInput,
    packets: ReadonlyArray<Uint8Array>,
    voicedMs: number,
    endedAt: number,
  ) =>
    Effect.gen(function* () {
      const began = Date.now();
      const text = yield* stt.transcribe(muxOggOpus(packets), 'audio/ogg').pipe(
        Effect.onExit((exit) =>
          Effect.sync(() =>
            activity.emit({
              type: 'speech',
              t: Date.now(),
              kind: 'stt',
              ms: Date.now() - began,
              ok: exit._tag === 'Success',
            }),
          ),
        ),
      );
      const noise = !hasWords(text)
        ? 'unrecognized'
        : voicedMs < cfg.fillerMaxMs && isFiller(text)
          ? 'filler'
          : text.split(/\s+/).length >= 3 &&
              echoRatio(text, floor.recentlySaid(sessionId)) >= cfg.echoRatio
            ? 'echo'
            : undefined;
      floor.noteClip(sessionId, speakerId, noise === undefined || noise === 'filler');
      if (noise) {
        activity.emit({ type: 'noise', t: Date.now(), sessionId, reason: noise });
        yield* Effect.logDebug('dropped noise', { sessionId, noise, voicedMs });
        return;
      }
      const room = yield* context();
      yield* inbox.append(sessionId, {
        type: 'utterance',
        t: endedAt,
        speakerId,
        speaker: speakerName,
        text,
        voicedMs: Math.round(voicedMs),
        ...(speakerOwner ? { owner: true as const } : {}),
        ...(room.occupantCount === null ? {} : { occupants: room.occupantCount }),
        ...(room.oneOnOne ? { oneOnOne: true as const } : {}),
      });
      // Content stays out of logs.
      yield* Effect.logInfo('heard', { sessionId, speaker: speakerName, chars: text.length });
    }).pipe(logFailure('utterance'), Effect.withTracer(tracer));

  return {
    onSessionStart: ({ sessionId, host, roomId, spaceId, resumed }) =>
      record(sessionId, {
        type: 'session_started',
        t: Date.now(),
        host,
        roomId,
        spaceId,
        ...(resumed ? { resumed: true as const } : {}),
      }),
    onSessionEnd: ({ sessionId, reason }) =>
      speaker
        .close(sessionId)
        .pipe(
          Effect.andThen(record(sessionId, { type: 'session_ended', t: Date.now(), reason })),
          Effect.ensuring(Effect.sync(() => floor.forget(sessionId))),
        ),
    onParticipantJoin: ({ sessionId, participantId, displayName, owner }) =>
      record(sessionId, {
        type: 'participant_joined',
        t: Date.now(),
        participantId,
        name: displayName,
        ...(owner ? { owner: true as const } : {}),
      }),
    onParticipantLeave: ({ sessionId, participantId, displayName }) =>
      record(sessionId, {
        type: 'participant_left',
        t: Date.now(),
        participantId,
        name: displayName,
      }),
    // Speech stops here, at once. The event tells whoever runs the agents to drop queued replies.
    onInterrupt: ({ sessionId, participantId, displayName }) =>
      speaker.stop(sessionId).pipe(
        Effect.andThen(
          record(sessionId, {
            type: 'interrupt',
            t: Date.now(),
            participantId,
            name: displayName,
          }),
        ),
      ),
    onText: ({ sessionId, speakerId, speakerName, speakerOwner, text, attachments, context }) =>
      Effect.gen(function* () {
        const images = attachments ?? [];
        if (!hasWords(text) && images.length === 0) return;
        // Images sent with no words still make a line: it says how many there are.
        if (!hasWords(text))
          text = images.length === 1 ? '(an image)' : `(${images.length} images)`;
        const room = yield* context();
        yield* inbox.append(sessionId, {
          type: 'utterance',
          t: Date.now(),
          speakerId,
          speaker: speakerName,
          text: text.trim(),
          voicedMs: 0,
          typed: true,
          ...(images.length ? { attachments: images } : {}),
          ...(speakerOwner ? { owner: true as const } : {}),
          ...(room.occupantCount === null ? {} : { occupants: room.occupantCount }),
          ...(room.oneOnOne ? { oneOnOne: true as const } : {}),
        });
        yield* Effect.logInfo('typed', { sessionId, speaker: speakerName, chars: text.length });
      }).pipe(logFailure('typed line'), Effect.withTracer(tracer)),
    onVoiceStream: (input) =>
      Effect.gen(function* () {
        const { sessionId, speakerId, speakerName, packets, scope } = input;
        const collected: Uint8Array[] = [];
        let ms = 0;
        let bargedIn = false;
        // Publish this utterance to the floor check while it's in progress.
        const { handle, end } = floor.begin(sessionId, speakerId, speakerName);
        yield* Stream.runForEach(packets, (pkt) =>
          Effect.gen(function* () {
            if (ms >= cfg.maxSpeechMs) return;
            collected.push(pkt);
            if (!isSilenceFrame(pkt)) ms += opusPacketSamples(pkt) / 48;
            handle.voicedMs = ms;
            if (cfg.hardBargeInMs <= 0 || bargedIn || ms < cfg.hardBargeInMs) return;
            if (!speaker.isSpeaking(sessionId)) return;
            bargedIn = true;
            yield* speaker.stop(sessionId);
          }),
        ).pipe(Effect.ensuring(Effect.sync(end)));
        if (ms < cfg.minSpeechMs) return;
        // Hand off so this speaker's next utterance can start capturing immediately.
        yield* Effect.forkIn(scope)(transcribe(input, collected, ms, Date.now()));
      }),
  } satisfies Partial<Handlers>;
});
