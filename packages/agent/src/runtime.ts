import { Inbox, InboxFeed, Speaker, type ConversationEvent } from '@teno/conversations';
import { Activity } from '@teno/core';
import { Cause, Config, Effect, FiberMap, Layer, Stream } from 'effect';
import { makeSpeakerAgent, makeWorkerAgent } from './agent.ts';
import {
  Classifier,
  addresses,
  decideOverlap,
  decideReply,
  type TranscriptLine,
} from './classifier.ts';
import { speakerPrompt, workerPrompt } from './prompts.ts';
import { WorkerSandbox } from './sandbox.ts';
import { WebFetch } from './web.ts';
import { WorkerNativeTools } from './worker.ts';

export const agentConfig = Config.all({
  name: Config.String('AGENT_NAME').pipe(Config.withDefault('Teno')),
  /** For this long after the agent speaks, an unnamed follow-up can still be meant for it. */
  engagedWindowMs: Config.Int('AGENT_ENGAGED_WINDOW_MS').pipe(Config.withDefault(45_000)),
  /** Start a worker turn when P(needs work beyond conversation) is at least this. */
  researchThreshold: Config.Number('AGENT_RESEARCH_THRESHOLD').pipe(Config.withDefault(0.8)),
  /** If the speaker seems to have trailed off, hold the first word this long. */
  incompleteWaitMs: Config.Int('AGENT_INCOMPLETE_WAIT_MS').pipe(Config.withDefault(1_000)),
  /** How many recent lines are sent to the classifier. */
  classifierLines: Config.Int('AGENT_CLASSIFIER_LINES').pipe(Config.withDefault(8)),
  maxSteps: Config.Int('AGENT_MAX_STEPS').pipe(Config.withDefault(4)),
  workerMaxSteps: Config.Int('AGENT_WORKER_MAX_STEPS').pipe(Config.withDefault(24)),
  maxHistory: Config.Int('AGENT_MAX_HISTORY').pipe(Config.withDefault(120)),
});

/**
 * What the background worker works with: its sandbox and page fetching. Needs `Sandbox` (the
 * fallback when no sandbox service is configured). Add `WorkerModel` and `WorkerNativeTools`
 * to give the worker its own model and that provider's built-in tools, such as web search.
 */
export const WorkerEnvironment = Layer.mergeAll(WorkerSandbox.layer, WebFetch.layer);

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
 * Connects conversations to agents. Every new utterance is classified first:
 *
 *   spoken during playback?  → overlap classifier → stop playback, or continue
 *   expects a reply?         → start a speaker turn with the lines it has not been shown
 *   needs research?          → start a worker turn, which ends in a note for the speaker
 *
 * Nothing here generates text. An agent turn does, and one starts only on a `reply` or
 * `maybe` decision.
 */
export const AgentRuntime = Layer.effectDiscard(
  Effect.gen(function* () {
    const cfg = yield* agentConfig;
    const feed = yield* InboxFeed;
    const inbox = yield* Inbox;
    const classifier = yield* Classifier;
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

    const startSpeakerTurn = (sessionId: string, why: string, waitMs?: number) =>
      FiberMap.run(
        replies,
        sessionId,
      )(
        Effect.gen(function* () {
          const events = yield* inbox.read(sessionId);
          yield* speaker.runTurn(
            `${why}\nConversation ${sessionId} (/conversations/${sessionId}.jsonl), new lines:\n${unseen(sessionId, events)}`,
            { waitMs },
          );
        }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : Effect.logWarning('speaker turn failed', Cause.squash(cause)),
          ),
        ),
      );

    const worker = yield* makeWorkerAgent({
      name: 'worker',
      system: workerPrompt(
        cfg.name,
        (yield* WorkerNativeTools).map((tool) => tool.name),
      ),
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
            speaker.runTurn(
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
          .slice(-cfg.classifierLines)
          .map((e) =>
            e.type === 'said'
              ? { speaker: cfg.name, text: e.text }
              : { speaker: e.speaker, text: e.text },
          );

        // They talked over the agent: a real interruption, or just "yeah" and side talk?
        if (voice.isSpeaking(sessionId)) {
          const began = Date.now();
          const overlap = yield* classifier.overlap({
            agent: cfg.name,
            agentSaying: voice.saying(sessionId) ?? saying.get(sessionId) ?? '',
            said: { speaker: said.speaker, text: said.text },
          });
          const action = decideOverlap(overlap);
          activity.emit({
            type: 'classification',
            t: Date.now(),
            sessionId,
            classifier: 'overlap',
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
        const verdict = yield* classifier.turn({ agent: cfg.name, transcript });
        const decision = decideReply(verdict, {
          named: addresses(cfg.name, said.text),
          engaged: Date.now() - (lastSpoke.get(sessionId) ?? 0) < cfg.engagedWindowMs,
          oneOnOne: said.oneOnOne === true,
          sameSpeaker: lastAnswered(events) === said.speakerId,
        });
        activity.emit({
          type: 'classification',
          t: Date.now(),
          sessionId,
          classifier: 'turn',
          decision,
          ms: Date.now() - began,
          speaker: said.speaker,
          text: said.text,
          verdict,
        });
        yield* Effect.logInfo('turn', { sessionId, decision, ...verdict });
        // Below the threshold this line starts no turn. A reply already on its way is left alone, so an
        // "mm-hmm" during the pause does not discard the answer to the real question.
        if (decision === 'ignore') return;

        // Only work on what the agent is sure it was asked.
        const researching = decision === 'reply' && verdict.needsResearch >= cfg.researchThreshold;
        if (researching) {
          yield* FiberMap.run(
            work,
            `${sessionId}:${said.t}`,
          )(
            worker.runTurn(
              `Conversation ${sessionId} (/conversations/${sessionId}.jsonl) needs work. ${said.speaker} said: ${JSON.stringify(said.text)}`,
            ),
          );
        }
        const waitMs = verdict.complete >= 0.5 ? 0 : cfg.incompleteWaitMs;
        yield* startSpeakerTurn(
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
            // Classify each line in its own fiber so a slow call never delays the next line.
            return Effect.asVoid(
              Effect.forkScoped(
                onUtterance(conversationId, event).pipe(
                  Effect.catchCause((cause) =>
                    Cause.hasInterruptsOnly(cause)
                      ? Effect.void
                      : Effect.logWarning('turn failed', Cause.squash(cause)),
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
