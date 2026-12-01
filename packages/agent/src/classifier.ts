import { Context, Effect, Layer, Schema } from 'effect';
import { Decision, DecisionModel } from 'effect/ai';

export type TranscriptLine = { readonly speaker: string; readonly text: string };

export type TurnVerdict = {
  /** P(the last speaker finished their thought) */
  readonly complete: number;
  /** P(the last line calls the agent by name, allowing for speech-to-text misspellings) */
  readonly namesAgent: number;
  /** P(the last line is spoken to the agent) */
  readonly toAgent: number;
  /** P(the last line is spoken to another person in the room) */
  readonly toSomeoneElse: number;
  /** P(the last line asks for an answer or action from whoever it is spoken to) */
  readonly expectsResponse: number;
  /** P(the last line answers a question the agent asked) */
  readonly answersAgent: number;
  /** P(the last line is about what the agent was just talking about) */
  readonly onAgentTopic: number;
  /** P(doing what was asked takes work beyond conversation: looking something up, changing code) */
  readonly needsResearch: number;
};

const Line = Schema.Struct({ speaker: Schema.String, text: Schema.String });

/**
 * One request, several atomic yes/no questions: each asks about a single thing, and code
 * combines them (see {@link decideReply}). A compound "should the agent reply" question blurs
 * who is being addressed with whether anything was asked.
 */
export const TurnDecision = Decision.make({
  input: Schema.Struct({
    agent: Schema.String,
    transcript: Schema.Array(Line),
    last: Line,
  }),
  decisions: {
    complete: Decision.probability({
      instructions: 'Is `last` a complete thought?',
      criteria: {
        true: 'The speaker finished what they were saying: a whole question, statement, request or reaction, however short.',
        false:
          'The speaker stopped mid-sentence and will continue: it ends on a filler (um, so, like), a conjunction (and, but, because), an unfinished list, or a clause with its ending missing.',
      },
    }),
    namesAgent: Decision.probability({
      instructions: 'Does the speaker of `last` call `agent` by its name to get its attention?',
      criteria: {
        true: 'The name of `agent` is used to address it. `last` is speech-to-text, so the name may be misspelled or split into similar-sounding words.',
        false:
          'No name is used, another name is used, or the name of `agent` only comes up while talking about it to someone else.',
      },
    }),
    toAgent: Decision.probability({
      instructions:
        'Is `last` spoken to `agent`? `transcript` is the conversation so far; `agent` is a voice assistant taking part in it.',
      criteria: {
        true: 'The speaker is talking to `agent`: calls it by name (speech-to-text may misspell the name), continues an exchange they were just having with `agent`, answers a question `agent` asked, or reacts to what `agent` just said to them.',
        false:
          'The speaker is talking to another person, to the room in general, or to themselves. Talking about `agent` in the third person, or quoting something said to it earlier, is not talking to it.',
      },
    }),
    toSomeoneElse: Decision.probability({
      instructions: 'Is `last` spoken to a person other than `agent`?',
      criteria: {
        true: 'The speaker names another person, replies to something another person said, or is carrying on a conversation between people that `agent` is not part of.',
        false: 'The speaker is talking to `agent`, or to nobody in particular.',
      },
    }),
    expectsResponse: Decision.probability({
      instructions: 'Does `last` ask for an answer or an action from whoever it is spoken to?',
      criteria: {
        true: 'A question, a request, an instruction, a correction that needs fixing, or a greeting that invites one back.',
        false:
          'A statement, an acknowledgement (okay, right, thanks, got it), a reaction (ha, wow), or a rhetorical question nobody is meant to answer.',
      },
    }),
    answersAgent: Decision.probability({
      instructions: 'Is `last` an answer to a question that `agent` asked in `transcript`?',
      criteria: {
        true: 'The most recent line from `agent` asked something, and `last` supplies what it asked for.',
        false: '`agent` has not asked anything recently, or `last` is about something else.',
      },
    }),
    onAgentTopic: Decision.probability({
      instructions:
        'Is `last` about the same subject as the most recent line from `agent` in `transcript`?',
      criteria: {
        true: 'It continues, questions, corrects or reacts to the thing `agent` just said.',
        false:
          'It starts or continues a different subject, or `agent` has not said anything in `transcript`.',
      },
    }),
    needsResearch: Decision.probability({
      instructions: 'Does doing what `last` asks take more than answering from general knowledge?',
      criteria: {
        true: 'It asks to look something up, find current or specific information, go back through what was said earlier, compile a list, or prepare material. Or it asks for something to be done in a code repository: read, explain, write, fix, review, run, test, commit, push, open a pull request. Or it asks about or for something in another service the team uses: an issue tracker, a calendar, a chat workspace, an integration. Or it confirms, corrects or adds to such work that `agent` was asked for earlier in `transcript`.',
        false:
          'It is small talk, an opinion, or a question a knowledgeable person could answer immediately from memory.',
      },
    }),
  },
});

export type OverlapVerdict = {
  /** P(the person wants the agent to stop talking or yield the floor) */
  readonly wantsStop: number;
  /** P(what was said is spoken to, or about what is being said by, the agent) */
  readonly toAgent: number;
};

/**
 * Two questions rather than a three-way choice with an "other" option: a catch-all option
 * competes with the real ones for probability, so neither number says what to do.
 */
export const OverlapDecision = Decision.make({
  input: Schema.Struct({ agent: Schema.String, agentSaying: Schema.String, said: Line }),
  decisions: {
    wantsStop: Decision.probability({
      instructions:
        '`agent` is speaking `agentSaying` aloud right now and `said` was spoken over it. Does `said` want `agent` to stop talking?',
      criteria: {
        true: 'It tells `agent` to stop, wait or be quiet, says it is wrong or off topic, dismisses the answer (never mind, enough), or asks `agent` something new.',
        false:
          'It is a short acknowledgement or reaction while listening (yeah, mm-hmm, right, okay, interesting, laughter), a fragment repeating words of `agentSaying`, or something said to another person.',
      },
    }),
    toAgent: Decision.probability({
      instructions:
        '`agent` is speaking `agentSaying` aloud right now. Is `said` spoken to `agent` or about what `agent` is saying?',
      criteria: {
        true: 'It responds to, reacts to, or addresses `agent` or the thing `agent` is talking about.',
        false:
          'It is a separate conversation with another person, or about something unrelated to what `agent` is saying.',
      },
    }),
  },
});

/**
 * Is a line about one piece of work? Asked to find the session a request continues, and to
 * notice that the talk in a session has left its subject.
 */
export const AboutDecision = Decision.make({
  input: Schema.Struct({
    /** What the work is: its title, what was asked, and where it stands. */
    work: Schema.String,
    transcript: Schema.Array(Line),
    last: Line,
  }),
  decisions: {
    about: Decision.probability({
      instructions:
        '`work` describes one piece of work a team is doing. Is `last` (the latest line of `transcript`) about that work?',
      criteria: {
        true: '`last` asks for, discusses, corrects or continues the work in `work`: the same repository, change, pull request, bug, document or question. A short reaction or acknowledgement in the middle of talk about that work counts.',
        false:
          '`last` is about a different task, repository, project or subject: other work to do later, another tool, plans, or talk that has nothing to do with `work`.',
      },
    }),
  },
});

/**
 * Does work asked for in the main room want a session of its own? Quick lookups are done in
 * the main room; long research and changes to code get a session, so that their progress and
 * results do not take over the room's conversation.
 */
export const OwnSessionDecision = Decision.make({
  input: Schema.Struct({ transcript: Schema.Array(Line), last: Line }),
  decisions: {
    ownSession: Decision.probability({
      instructions:
        '`last` (the latest line of `transcript`) asks for work in a room where several people talk. Is it long work that would take over the conversation if it were done and reported there?',
      criteria: {
        true: 'It asks to change something: write, fix, refactor, implement, add tests, review a pull request, rebase, commit, push, set something up. Or it asks for research with many steps: investigate a bug, compare options in depth, read through a codebase, prepare a report or plan.',
        false:
          'It is a quick lookup with a short answer: list open issues or pull requests, check a version, a status, a setting or a date, find one fact, say what one file or function does, file a single issue that was just described.',
      },
    }),
  },
});

/** Without a model: a line that asks for a change or a long investigation wants a session. */
const LONG_WORK =
  /\b(?:implement\w*|build\w*|writ\w*|fix\w*|refactor\w*|chang\w*|add(?:s|ed|ing)?|remov\w*|delet\w*|review\w*|rebas\w*|commit\w*|push\w*|merg\w*|test\w*|debug\w*|investigat\w*|migrat\w*|upgrad\w*|set ?up|research\w*|prototyp\w*|design\w*)\b/i;
const heuristicOwnSession = (last: string) => (LONG_WORK.test(last) ? 1 : 0);

const STOP_WORDS = new Set(
  'the a an and or but to of in on for with is are was be it this that we you i can could would should please do does did have has what how why when where which about at as from by not so if then there here just'.split(
    ' ',
  ),
);
const contentWords = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .split(' ')
      .filter((w) => w.length > 2 && !STOP_WORDS.has(w)),
  );
/** Without a model: the share of the line's content words that the work's description has. */
const heuristicAbout = (work: string, last: string) => {
  const line = contentWords(last);
  if (line.size === 0) return 0.5;
  const known = contentWords(work);
  let shared = 0;
  for (const w of line) if (known.has(w)) shared++;
  return Math.min(1, (shared / line.size) * 2);
};

/** Words that may surround a stop phrase without changing what it means. */
const FILLER = new Set([
  'please',
  'hey',
  'ok',
  'okay',
  'oh',
  'no',
  'just',
  'now',
  'right',
  'uh',
  'um',
]);

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);

/**
 * Is the whole line an instruction to stop talking? True only when nothing is left but one of
 * `phrases` once the agent's name and filler words are removed, so "Coral, stop please" counts
 * and "stop by the shop on the way" does not. No model is asked: this must be immediate.
 */
export const isStopPhrase = (name: string, text: string, phrases: ReadonlyArray<string>) => {
  const own = new Set(words(name));
  const rest = words(text)
    .filter((w) => !own.has(w) && !FILLER.has(w))
    .join(' ');
  return rest !== '' && phrases.some((phrase) => words(phrase).join(' ') === rest);
};

/** Does `text` mention the agent by name (tolerating a split like "co ral")? */
export const addresses = (name: string, text: string) => {
  const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return squash(text).includes(squash(name));
};

const heuristicTurn = (agent: string, transcript: ReadonlyArray<TranscriptLine>): TurnVerdict => {
  const named = addresses(agent, transcript.at(-1)?.text ?? '');
  return {
    complete: 1,
    namesAgent: named ? 1 : 0,
    toAgent: named ? 1 : 0,
    toSomeoneElse: named ? 0 : 0.5,
    expectsResponse: named ? 1 : 0.5,
    answersAgent: 0,
    onAgentTopic: 0,
    needsResearch: 0,
  };
};
const heuristicOverlap = (agent: string, said: string): OverlapVerdict => {
  const words = said.trim().split(/\s+/).length;
  return { wantsStop: words >= 3 ? 1 : 0, toAgent: addresses(agent, said) || words < 3 ? 1 : 0.5 };
};

/**
 * The classification done on every line before any agent turn starts. Each is one
 * structured-decision call that answers in about 100 ms; none of them generates text.
 * They report probabilities; {@link decideReply} and {@link decideOverlap} turn them into actions.
 */
export class Classifier extends Context.Service<
  Classifier,
  {
    readonly turn: (input: {
      readonly agent: string;
      /** Recent lines, oldest first; the last one is the line being judged. */
      readonly transcript: ReadonlyArray<TranscriptLine>;
    }) => Effect.Effect<TurnVerdict>;
    /** Someone spoke while the agent was talking. */
    readonly overlap: (input: {
      readonly agent: string;
      readonly agentSaying: string;
      readonly said: TranscriptLine;
    }) => Effect.Effect<OverlapVerdict>;
    /** P(the last line of `transcript` is about the piece of work described in `work`). */
    readonly about: (input: {
      readonly work: string;
      readonly transcript: ReadonlyArray<TranscriptLine>;
    }) => Effect.Effect<number>;
    /** P(the work the last line of `transcript` asks for wants a session of its own). */
    readonly ownSession: (input: {
      readonly transcript: ReadonlyArray<TranscriptLine>;
    }) => Effect.Effect<number>;
  }
>()('@chorus/agent/Classifier') {
  /**
   * Classifier answered by whatever `DecisionModel` is provided (TypeSafe Jev in the template).
   * A slow or failed call falls back to the heuristics, so a classification never delays the conversation.
   */
  static readonly decisionModel = Layer.effect(
    Classifier,
    Effect.gen(function* () {
      const model = yield* DecisionModel.DecisionModel;
      const guarded = <A>(what: string, call: Effect.Effect<A, unknown>, fallback: () => A) =>
        call.pipe(
          Effect.timeout('2 seconds'),
          Effect.catch((error) =>
            Effect.as(Effect.logWarning(`classifier ${what} failed`, String(error)), fallback()),
          ),
          Effect.withSpan(`classifier.${what}`),
        );
      return Classifier.of({
        turn: ({ agent, transcript }) =>
          guarded(
            'turn',
            model
              .decide(TurnDecision, {
                input: { agent, transcript, last: transcript.at(-1) ?? { speaker: '', text: '' } },
              })
              .pipe(
                Effect.map(({ answers }): TurnVerdict => ({
                  complete: answers.complete.probability,
                  namesAgent: answers.namesAgent.probability,
                  toAgent: answers.toAgent.probability,
                  toSomeoneElse: answers.toSomeoneElse.probability,
                  expectsResponse: answers.expectsResponse.probability,
                  answersAgent: answers.answersAgent.probability,
                  onAgentTopic: answers.onAgentTopic.probability,
                  needsResearch: answers.needsResearch.probability,
                })),
              ),
            () => heuristicTurn(agent, transcript),
          ),
        overlap: (input) =>
          guarded(
            'overlap',
            model.decide(OverlapDecision, { input }).pipe(
              Effect.map(({ answers }): OverlapVerdict => ({
                wantsStop: answers.wantsStop.probability,
                toAgent: answers.toAgent.probability,
              })),
            ),
            () => heuristicOverlap(input.agent, input.said.text),
          ),
        about: ({ work, transcript }) =>
          guarded(
            'about',
            model
              .decide(AboutDecision, {
                input: { work, transcript, last: transcript.at(-1) ?? { speaker: '', text: '' } },
              })
              .pipe(Effect.map(({ answers }) => answers.about.probability)),
            () => heuristicAbout(work, transcript.at(-1)?.text ?? ''),
          ),
        ownSession: ({ transcript }) =>
          guarded(
            'ownSession',
            model
              .decide(OwnSessionDecision, {
                input: { transcript, last: transcript.at(-1) ?? { speaker: '', text: '' } },
              })
              .pipe(Effect.map(({ answers }) => answers.ownSession.probability)),
            () => heuristicOwnSession(transcript.at(-1)?.text ?? ''),
          ),
      });
    }),
  );

  /** No model: the agent's name decides replies; three or more words count as an interruption. */
  static readonly heuristic = Layer.succeed(
    Classifier,
    Classifier.of({
      turn: ({ agent, transcript }) => Effect.succeed(heuristicTurn(agent, transcript)),
      overlap: (input) => Effect.succeed(heuristicOverlap(input.agent, input.said.text)),
      about: ({ work, transcript }) =>
        Effect.succeed(heuristicAbout(work, transcript.at(-1)?.text ?? '')),
      ownSession: ({ transcript }) =>
        Effect.succeed(heuristicOwnSession(transcript.at(-1)?.text ?? '')),
    }),
  );
}

/**
 * `reply`: start a speaker turn. `maybe`: start one with a note that the line may be for
 * someone else; the model may end the turn without speaking. `ignore`: start no turn.
 */
export type ReplyDecision = 'reply' | 'maybe' | 'ignore';

export type ReplyContext = {
  /** The agent's name appears in the line (checked in code, tolerant of spacing). */
  readonly named: boolean;
  /** The agent spoke in this conversation recently. */
  readonly engaged: boolean;
  /** The host verified the agent and this speaker are alone together. */
  readonly oneOnOne: boolean;
  /** This speaker is the person the agent last answered. */
  readonly sameSpeaker: boolean;
};

/** Clear yes, clear no, and a middle band that gets its own outcome instead of being rounded. */
export const YES = 0.7;
export const NO = 0.3;

/**
 * Combines the atomic answers. Thresholds were set against the labelled cases in
 * `scripts/classifier-cases.ts` (run `scripts/classifier-eval.ts`); re-run it before changing them, and
 * pin `CLASSIFIER_MODEL` to a version if you tune closely.
 */
export const decideReply = (v: TurnVerdict, context: ReplyContext): ReplyDecision => {
  // An exact match is certain; the model catches what speech-to-text mangled ("Tino").
  const c = { ...context, named: context.named || v.namesAgent >= YES };
  // People talking to each other. The agent's name, or a strong sign it is meant, overrides.
  if (v.toSomeoneElse >= 0.6 && v.toAgent < YES && !c.named) return 'ignore';
  // Nothing to answer: "okay", "thanks", a reaction, a remark to the room. A line that trails
  // off after the agent's name still counts; the rest of it is coming.
  const unfinished = v.complete < 0.5 && c.named;
  if (v.expectsResponse < 0.5 && v.answersAgent < 0.6 && !unfinished) return 'ignore';
  if (c.named && v.toAgent >= 0.5) return 'reply';
  if (v.toAgent >= YES) {
    // Unnamed but apparently meant for the agent: sure only when nobody else could be meant,
    // or it plainly continues the exchange the agent is in.
    const continues = c.engaged && v.onAgentTopic >= 0.5;
    if (c.oneOnOne || v.answersAgent >= 0.6 || continues) return 'reply';
    // Mid-exchange, someone else starts a new subject without the agent's name: that is people
    // talking to each other ("did you feed the dog?"), however answerable it looks.
    if (c.engaged && !c.sameSpeaker) return 'ignore';
    return 'maybe';
  }
  if (v.toAgent >= NO && (c.engaged || c.oneOnOne)) return 'maybe';
  return 'ignore';
};

/**
 * Stop only for speech that both wants the agent to stop and is aimed at it. "Hang on, I need
 * my charger" wants a pause from someone else; "mm-hmm" is aimed at the agent but wants more.
 *
 * The bar is deliberately not higher: in the cases "okay okay, shorter please" scored 0.75 and
 * "sorry, excuse me" 0.70. Being cut off by a stray apology costs one sentence; talking over a
 * request to stop costs the room's patience.
 */
export const decideOverlap = (v: OverlapVerdict): 'stop' | 'continue' =>
  v.wantsStop >= YES && v.toAgent >= 0.4 ? 'stop' : 'continue';
