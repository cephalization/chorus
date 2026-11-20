import { Inbox, InboxFeed, Speaker, type ConversationEvent } from '@teno/conversations';
import { Activity } from '@teno/core';
import { Cause, Config, Effect, FiberMap, Layer, Stream } from 'effect';
import { makeSpeakerAgent, makeWorkerAgent } from './agent.ts';
import { Gates, addresses, decideOverlap, decideReply, type TranscriptLine } from './gates.ts';
import { speakerPrompt, workerPrompt } from './prompts.ts';

export const agentConfig = Config.all({
  name: Config.String('AGENT_NAME').pipe(Config.withDefault('Teno')),
  /** For this long after the agent speaks, an unnamed follow-up can still be meant for it. */
  engagedWindowMs: Config.Int('AGENT_ENGAGED_WINDOW_MS').pipe(Config.withDefault(45_000)),
  /** Wake the background worker when P(needs work beyond conversation) is at least this. */
  researchThreshold: Config.Number('AGENT_RESEARCH_THRESHOLD').pipe(Config.withDefault(0.8)),
  /** If the speaker seems to have trailed off, hold the first word this long. */
  incompleteWaitMs: Config.Int('AGENT_INCOMPLETE_WAIT_MS').pipe(Config.withDefault(1_000)),
  /** How many recent lines the gates see. */
  gateLines: Config.Int('AGENT_GATE_LINES').pipe(Config.withDefault(8)),
  maxSteps: Config.Int('AGENT_MAX_STEPS').pipe(Config.withDefault(4)),
  workerMaxSteps: Config.Int('AGENT_WORKER_MAX_STEPS').pipe(Config.withDefault(12)),
  maxHistory: Config.Int('AGENT_MAX_HISTORY').pipe(Config.withDefault(120)),
});

/** Who the agent was answering the last time it spoke: the speaker of the line before it. */
export const lastAnswered = (events: ReadonlyArray<ConversationEvent>): string | undefined => {
  const spoke = events.findLastIndex((e) => e.type === 'said');
  for (let i = spoke - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === 'utterance') return e.speakerId;
  }
  return undefined;
};

const isSpeech = (
  e: ConversationEvent,
): e is Extract<ConversationEvent, { type: 'utterance' | 'said' }> =>
  e.type === 'utterance' || e.type === 'said';

/**
 * Wires conversations to agents. Every new utterance passes the gates first:
 *
 *   talking over the agent?  → overlap gate → stop it (or ignore a backchannel)
 *   expects a reply?         → wake the speaker with the lines it has not seen
 *   needs real work?         → wake the background worker, which hands a note back
 *
 * Nothing here generates text; the agents do, and only when a gate lets a line through.
 */
export const AgentRuntime = Layer.effectDiscard(
  Effect.gen(function* () {
    const cfg = yield* agentConfig;
    const feed = yield* InboxFeed;
    const inbox = yield* Inbox;
    const gates = yield* Gates;
    const voice = yield* Speaker;
    const activity = yield* Activity;
    /** One pending or running speaker turn per conversation; a newer line replaces it. */
    const replies = yield* FiberMap.make<string>();
    const work = yield* FiberMap.make<string>();
    /** Per conversation: how many events the speaker has been shown. */
    const shown = new Map<string, number>();
    const lastSpoke = new Map<string, number>();
    const saying = new Map<string, string>();

    const speaker = yield* makeSpeakerAgent({
      name: 'speaker',
      system: speakerPrompt(cfg.name),
      maxSteps: cfg.maxSteps,
      maxHistory: cfg.maxHistory,
    });

    /** The lines this conversation gained since the speaker last looked, as it sees them. */
    const unseen = (sessionId: string, events: ReadonlyArray<ConversationEvent>) => {
      const from = shown.get(sessionId) ?? 0;
      shown.set(sessionId, events.length);
      return events
        .slice(Math.max(from, events.length - 40))
        .map((e) => JSON.stringify(e))
        .join('\n');
    };

    const wakeSpeaker = (sessionId: string, why: string, waitMs?: number) =>
      FiberMap.run(
        replies,
        sessionId,
      )(
        Effect.gen(function* () {
          const events = yield* inbox.read(sessionId);
          yield* speaker.wake(
            `${why}\nConversation ${sessionId} (/conversations/${sessionId}.jsonl), new lines:\n${unseen(sessionId, events)}`,
            { waitMs },
          );
        }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : Effect.logWarning('speaker wake failed', Cause.squash(cause)),
          ),
        ),
      );

    const worker = yield* makeWorkerAgent({
      name: 'worker',
      system: workerPrompt(cfg.name),
      maxSteps: cfg.workerMaxSteps,
      maxHistory: cfg.maxHistory,
      // Queued behind whatever the speaker is doing, never replacing it: the speaker's own
      // turns run in order, and a reply in flight is worth more than the note.
      handoff: (sessionId, summary) =>
        Effect.asVoid(
          FiberMap.run(
            work,
            `handoff:${sessionId}`,
          )(
            speaker.wake(
              `The researcher finished work for conversation ${sessionId}: ${summary}\nSay it only if the room still needs it and you have not already said it.`,
            ),
          ),
        ),
    });

    const onUtterance = (
      sessionId: string,
      said: Extract<ConversationEvent, { type: 'utterance' }>,
    ) =>
      Effect.gen(function* () {
        const events = yield* inbox.read(sessionId);
        const transcript: TranscriptLine[] = events
          .filter(isSpeech)
          .slice(-cfg.gateLines)
          .map((e) =>
            e.type === 'said'
              ? { speaker: cfg.name, text: e.text }
              : { speaker: e.speaker, text: e.text },
          );

        // They talked over the agent: a real interruption, or just "yeah" and side talk?
        if (voice.isSpeaking(sessionId)) {
          const began = Date.now();
          const overlap = yield* gates.overlap({
            agent: cfg.name,
            agentSaying: voice.saying(sessionId) ?? saying.get(sessionId) ?? '',
            said: { speaker: said.speaker, text: said.text },
          });
          const action = decideOverlap(overlap);
          activity.emit({
            type: 'gate',
            t: Date.now(),
            sessionId,
            gate: 'overlap',
            decision: action,
            ms: Date.now() - began,
            speaker: said.speaker,
            text: said.text,
            verdict: overlap,
          });
          yield* Effect.logInfo('overlap', { sessionId, action, ...overlap });
          if (action !== 'stop') return;
          yield* FiberMap.remove(replies, sessionId);
          yield* voice.stop(sessionId);
        }

        const began = Date.now();
        const verdict = yield* gates.turn({ agent: cfg.name, transcript });
        const decision = decideReply(verdict, {
          named: addresses(cfg.name, said.text),
          engaged: Date.now() - (lastSpoke.get(sessionId) ?? 0) < cfg.engagedWindowMs,
          oneOnOne: said.oneOnOne === true,
          sameSpeaker: lastAnswered(events) === said.speakerId,
        });
        activity.emit({
          type: 'gate',
          t: Date.now(),
          sessionId,
          gate: 'turn',
          decision,
          ms: Date.now() - began,
          speaker: said.speaker,
          text: said.text,
          verdict,
        });
        yield* Effect.logInfo('turn', { sessionId, decision, ...verdict });
        // Below the bar this line wakes nobody. A reply already on its way is left alone, so an
        // "mm-hmm" during the pause does not discard the answer to the real question.
        if (decision === 'ignore') return;

        // Only work on what the agent is sure it was asked.
        const researching = decision === 'reply' && verdict.needsResearch >= cfg.researchThreshold;
        if (researching) {
          yield* FiberMap.run(
            work,
            `${sessionId}:${said.t}`,
          )(
            worker.wake(
              `Conversation ${sessionId} (/conversations/${sessionId}.jsonl) needs work. ${said.speaker} said: ${JSON.stringify(said.text)}`,
            ),
          );
        }
        const waitMs = verdict.complete >= 0.5 ? 0 : cfg.incompleteWaitMs;
        yield* wakeSpeaker(
          sessionId,
          [
            `${said.speaker} said: ${JSON.stringify(said.text)}`,
            ...(decision === 'maybe'
              ? [
                  'This was probably NOT meant for you: nobody used your name and other people are in the room. End your turn without calling respond, unless the line only makes sense as a question to you.',
                ]
              : []),
            ...(researching
              ? [
                  'The researcher has started on this; answer now only if you are sure, otherwise say briefly that you are checking.',
                ]
              : []),
          ].join(' '),
          waitMs,
        );
      });

    yield* Effect.forkScoped(
      Stream.fromPubSub(feed).pipe(
        Stream.runForEach(({ conversationId, event }) =>
          Effect.suspend(() => {
            if (event.type === 'said') {
              lastSpoke.set(conversationId, event.t);
              saying.set(conversationId, event.text);
              return Effect.void;
            }
            if (event.type === 'session_ended') {
              for (const map of [shown, lastSpoke, saying]) map.delete(conversationId);
              return FiberMap.remove(replies, conversationId);
            }
            if (event.type !== 'utterance') return Effect.void;
            // Gate each line in its own fiber so a slow gate never delays the next speaker.
            return Effect.asVoid(
              Effect.forkScoped(
                onUtterance(conversationId, event).pipe(
                  Effect.catchCause((cause) =>
                    Cause.hasInterruptsOnly(cause)
                      ? Effect.void
                      : Effect.logWarning('wake failed', Cause.squash(cause)),
                  ),
                ),
              ),
            );
          }),
        ),
      ),
    );
    yield* Effect.logInfo('agents ready', { name: cfg.name, roles: [speaker.name, worker.name] });
  }),
);
