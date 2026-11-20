import { Inbox, InboxFeed, Speaker, safeId, type ConversationEvent } from '@teno/conversations';
import { Activity } from '@teno/core';
import { Cause, Config, Effect, FiberMap, Layer, Stream } from 'effect';
import { makeSpeakerAgent, makeWorkerAgent } from './agent.ts';
import {
  Classifier,
  addresses,
  decideOverlap,
  decideReply,
  isStopPhrase,
  type TranscriptLine,
} from './classifier.ts';
import { speakerPrompt, workerPrompt } from './prompts.ts';
import { Sandbox, WorkerSandbox } from './sandbox.ts';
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
  /** Lines that stop the agent's speech at once, with no model call. Comma-separated. */
  stopPhrases: Config.String('AGENT_STOP_PHRASES').pipe(
    Config.withDefault(
      "stop, stop it, stop talking, hold on, hang on, quiet, be quiet, shut up, enough, that's enough, never mind, cancel",
    ),
    Config.map((list) =>
      list
        .split(',')
        .map((phrase) => phrase.trim())
        .filter(Boolean),
    ),
  ),
  maxSteps: Config.Int('AGENT_MAX_STEPS').pipe(Config.withDefault(4)),
  workerMaxSteps: Config.Int('AGENT_WORKER_MAX_STEPS').pipe(Config.withDefault(24)),
  maxHistory: Config.Int('AGENT_MAX_HISTORY').pipe(Config.withDefault(120)),
  /**
   * A worker turn is handed off with this much of the wall clock to spend, so research is
   * shaped by the wait it is asking of the room rather than by hope. 0 = no budget stated.
   */
  workerBudgetMs: Config.Int('AGENT_WORKER_BUDGET_MS').pipe(Config.withDefault(60_000)),
  /** Start a worker turn for a line that is not clearly for the agent but plainly needs work. */
  maybeResearch: Config.Boolean('AGENT_MAYBE_RESEARCH').pipe(Config.withDefault(true)),
  /** Lines of the conversation a reset turn is reminded of. 0 = none. */
  recapLines: Config.Int('AGENT_RECAP_LINES').pipe(Config.withDefault(20)),
  /** Characters of a researcher's note put in front of the speaker. */
  noteMaxChars: Config.Int('AGENT_NOTE_MAX_CHARS').pipe(Config.withDefault(8_000)),
  /** Sessions whose notes and scratch files are cleared when the session ends. */
  cleanupOnEnd: Config.Boolean('AGENT_CLEANUP_ON_END').pipe(Config.withDefault(true)),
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
 *   a stop phrase?           → stop playback and drop queued replies, no model call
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
    /**
     * Speaker turns, pending or running. A spoken line uses the conversation's own key, so a
     * newer one replaces it. A typed line gets a key of its own and waits its turn: typing is
     * not talking over anyone.
     */
    const replies = yield* FiberMap.make<string>();
    const typedKeys = new Map<string, Set<string>>();
    const work = yield* FiberMap.make<string>();
    /** Per conversation: how many events the speaker has been shown. */
    const shown = new Map<string, number>();
    const lastSpoke = new Map<string, number>();
    const saying = new Map<string, string>();
    /** The session a turn is running for, so a reset can look up what it needs. */
    let currentSession = '';

    const sandbox = yield* Sandbox;
    const workerSandbox = yield* WorkerSandbox;

    /**
     * Where a session's notes live. One file per session, named for the conversation, so a
     * session's notes can be found again — and cleared again — without reading anything.
     */
    const noteDir = (sessionId: string) => `/notes/${safeId(sessionId)}`;
    const notePath = (sessionId: string) => `${noteDir(sessionId)}.md`;

    /** The newest note for a session, to put in front of an agent that has lost its history. */
    const newestNote = (sessionId: string) =>
      Effect.gen(function* () {
        const dir = noteDir(sessionId);
        const names = yield* sandbox.list(dir);
        const newest = names.filter((name) => !name.endsWith('/')).at(-1);
        if (newest === undefined) return '';
        return yield* sandbox
          .read(`${dir}/${newest}`, { maxChars: cfg.noteMaxChars })
          .pipe(Effect.catch(() => Effect.succeed('')));
      });

    const speaker = yield* makeSpeakerAgent({
      name: 'speaker',
      system: speakerPrompt(cfg.name),
      maxSteps: cfg.maxSteps,
      maxHistory: cfg.maxHistory,
      // A reset speaker is told where the conversation stands, and what the researcher found,
      // instead of starting over with nothing.
      recap: () =>
        Effect.gen(function* () {
          const events = yield* inbox
            .read(currentSession)
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ConversationEvent>));
          const recent = events
            .slice(-cfg.recapLines)
            .map((e) => JSON.stringify(e))
            .join('\n');
          const note = yield* newestNote(currentSession);
          return [recent, note ? `The newest note for this session:\n${note}` : '']
            .filter(Boolean)
            .join('\n\n');
        }),
      readNote: (_sessionId, path) =>
        sandbox
          .read(path, { maxChars: cfg.noteMaxChars })
          .pipe(Effect.catch(() => Effect.succeed(''))),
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

    const dropReplies = (sessionId: string) =>
      Effect.suspend(() => {
        const keys = [sessionId, ...(typedKeys.get(sessionId) ?? [])];
        typedKeys.delete(sessionId);
        return Effect.forEach(keys, (key) => FiberMap.remove(replies, key), { discard: true });
      });

    /**
     * Stop the agent in a conversation: the reply being spoken and every reply queued behind
     * it. Every way of interrupting ends here: a stop phrase, the overlap classifier, or an
     * `interrupt` event from a host's stop button.
     */
    const interrupt = (sessionId: string) =>
      dropReplies(sessionId).pipe(Effect.andThen(voice.stop(sessionId)));

    const startSpeakerTurn = (
      sessionId: string,
      why: string,
      options: { readonly waitMs?: number; readonly queueKey?: string } = {},
    ) =>
      FiberMap.run(
        replies,
        options.queueKey ?? sessionId,
      )(
        Effect.gen(function* () {
          const events = yield* inbox.read(sessionId);
          currentSession = sessionId;
          yield* speaker.runTurn(
            `${why}\nConversation ${sessionId} (/conversations/${sessionId}.jsonl), new lines:\n${unseen(sessionId, events)}`,
            { waitMs: options.waitMs },
          );
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => void typedKeys.get(sessionId)?.delete(options.queueKey ?? '')),
          ),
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
      handoff: (sessionId, summary, note) =>
        Effect.asVoid(
          FiberMap.run(
            work,
            `handoff:${sessionId}`,
          )(
            Effect.sync(() => void (currentSession = sessionId)).pipe(
              Effect.andThen(
                // The note itself, not just its summary: the worker wrote it for the speaker,
                // and the speaker paying a shell call to read it would cost the room seconds.
                speaker.runTurnWithNote(
                  `The researcher finished work for conversation ${sessionId}: ${summary}\nSay it only if the room still needs it and you have not already said it. Answer from the note rather than guessing, and never read a URL or a file path aloud.`,
                  sessionId,
                  note,
                ),
              ),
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

        // A stop phrase, spoken or typed, stops the reply at once and asks for nothing else.
        if (voice.isSpeaking(sessionId) && isStopPhrase(cfg.name, said.text, cfg.stopPhrases)) {
          activity.emit({
            type: 'classification',
            t: Date.now(),
            sessionId,
            classifier: 'overlap',
            decision: 'stop',
            ms: 0,
            speaker: said.speaker,
            text: said.text,
            verdict: { stopPhrase: 1 },
          });
          yield* Effect.logInfo('stop phrase', { sessionId });
          return yield* interrupt(sessionId);
        }

        // Someone spoke during the reply: an interruption, or a "yeah" and side talk? A typed
        // line is neither. It cannot be talked over, so the reply carries on.
        if (voice.isSpeaking(sessionId) && !said.typed) {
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
          yield* interrupt(sessionId);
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

        // Work on what the agent is sure it was asked. A line that is not clearly for the agent
        // but plainly needs looking up gets a head start too, so the answer is not started from
        // nothing once the speaker works out that it was meant. If the room never asks, the note
        // is simply never used.
        const wantsWork = verdict.needsResearch >= cfg.researchThreshold;
        const researching = wantsWork && (decision === 'reply' || cfg.maybeResearch);
        if (researching) {
          const notes = yield* sandbox.list(noteDir(sessionId));
          const existing = notes
            .filter((name) => !name.endsWith('/'))
            .map((name) => `${noteDir(sessionId)}/${name}`);
          yield* FiberMap.run(
            work,
            `${sessionId}:${said.t}`,
          )(
            worker.runTurn(
              [
                `Conversation ${sessionId} (/conversations/${sessionId}.jsonl) needs work. ${said.speaker} said: ${JSON.stringify(said.text)}`,
                `Write your result to ${notePath(sessionId)} and hand it off from there.`,
                cfg.workerBudgetMs > 0
                  ? `You have about ${Math.round(cfg.workerBudgetMs / 1000)} seconds: hand off a partial answer rather than none.`
                  : '',
                existing.length
                  ? `Notes already written for this session: ${existing.join(', ')}. Extend one instead of doing the same work twice.`
                  : '',
                decision === 'maybe'
                  ? 'This line may not have been meant for the agent: a note is still worth having.'
                  : '',
              ]
                .filter(Boolean)
                .join('\n'),
            ),
          );
        }
        const waitMs = verdict.complete >= 0.5 ? 0 : cfg.incompleteWaitMs;
        const queueKey = said.typed ? `${sessionId}:${said.t}:${said.speakerId}` : undefined;
        if (queueKey) {
          const keys = typedKeys.get(sessionId) ?? new Set();
          typedKeys.set(sessionId, keys.add(queueKey));
        }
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
          { waitMs, ...(queueKey ? { queueKey } : {}) },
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
              return dropReplies(conversationId).pipe(
                // The session is over: its notes and scratch files are nobody's context now,
                // and a note left behind can answer a later question with an older answer.
                Effect.andThen(
                  cfg.cleanupOnEnd
                    ? sandbox
                        .remove(noteDir(conversationId))
                        .pipe(
                          Effect.andThen(workerSandbox.remove(`/work/${safeId(conversationId)}`)),
                        )
                    : Effect.void,
                ),
              );
            }
            if (event.type === 'interrupt') return interrupt(conversationId);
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
