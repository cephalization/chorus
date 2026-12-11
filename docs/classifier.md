# Classifier

A transcript line does not start an agent turn by itself. Each new utterance is first sent in
one request of atomic yes/no questions, which returns probabilities and generates no text. Each
question asks about one thing, and code combines the answers:

| Question          | Used for                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `namesAgent`      | Is the agent called by name? Catches what speech-to-text mangled; an exact match is checked in code.   |
| `toAgent`         | Is the line spoken to the agent?                                                                       |
| `toSomeoneElse`   | Is it spoken to another person? At 0.6 or above the line is ignored unless the agent is named.         |
| `expectsResponse` | Does it ask for an answer or action? Below 0.5 ("okay", "thanks", a reaction) the line is ignored.     |
| `answersAgent`    | Does it answer a question the agent asked? Counts as something to respond to.                          |
| `onAgentTopic`    | Is it about what the agent just said? Separates a follow-up from people changing the subject.          |
| `complete`        | Did the speaker finish? Below 0.5, the first word is held `AGENT_INCOMPLETE_WAIT_MS` (1000).           |
| `needsResearch`   | At `AGENT_RESEARCH_THRESHOLD` (0.8) or above, a line that is being answered also starts a worker turn. Below it the speaker is told none started, and can start one with `start_work`. |

The outcome is one of three, following the 0.7 / 0.3 bands TypeSafe recommends:

- **reply**: start a speaker turn. The agent was named, or the line is clearly for it and either
  continues its exchange or the host says the two are alone.
- **maybe**: start a speaker turn with a warning that the line is probably not for it; the
  turn may end without speech. An unnamed line that seems meant for the agent when other people are present.
  No worker turn starts for these.
- **ignore**: start no turn. This includes an unnamed, off-topic line from someone other than
  the person the agent was just answering: that is people talking to each other.

"Engaged" means the agent spoke within `AGENT_ENGAGED_WINDOW_MS` (45000). Whether the speaker
is alone with the agent comes from the host and is recorded on each utterance; it is never
asked of the model. A newer line that is not ignored replaces a reply still pending for that
conversation.

Work asked for in the main room is asked two more questions at once: `about`, for each open
session whose work has not ended (does the request continue it?), and `ownSession` (is it
long work, such as changes to code or research with many steps, rather than a quick lookup?).
A session matched at 0.75 or above gets the request. Otherwise, at
`AGENT_OWN_SESSION_THRESHOLD` (0.5) or above it gets a new session; below, it is done in the
main room. A line that names the pull request, issue or branch of an open session goes to
that session without either question. See [the main room and sessions](agents.md#the-main-room-and-sessions).

## Interrupting

Three things stop the agent, and all three end in the same place (`interrupt` in
`packages/agent/src/runtime.ts`), which stops playback and drops the replies queued behind it:

- **A stop phrase.** While the agent is speaking, a line that is nothing but "stop", "hold on",
  "that's enough" and the like (with or without its name or "please") stops it at once, with no
  model call. Spoken or typed. Set the list with `AGENT_STOP_PHRASES`.
- **A host's stop control.** A host calls `Hooks.onInterrupt`; the web host does when someone
  presses Stop. It is recorded in the inbox as an `interrupt` event.
- **The overlap classifier**, for anything else spoken during playback (below).

When someone speaks during playback, two questions are asked: does the speaker want the agent to stop
(`wantsStop`), and is it aimed at the agent (`toAgent`)? Speech stops only when the first is
0.7 or above and the second 0.4 or above, so "mm-hmm" and a remark to someone else do not
cut it off.

The questions are defined with Effect's `Decision` module and answered by whatever
`DecisionModel` layer is provided. The template uses
[TypeSafe Jev](https://docs.typesafe.ai/introduction) through `@effect/ai-typesafe`; a turn
request measured about 85 ms at the median and 130 ms at the 95th percentile. A request that
fails or takes longer than two seconds is replaced by heuristics, and so does everything when
`TYPESAFE_API_KEY` is unset: the agent then replies only when called by name.

## Tuning

`packages/agent/scripts/classifier-cases.ts` holds labelled conversation snippets, and
`classifier-eval.ts` runs them through the live classifier and prints every probability beside the
decision:

```sh
TYPESAFE_API_KEY=… REPEATS=3 node packages/agent/scripts/classifier-eval.ts
TYPESAFE_API_KEY=… HELD_OUT=1 node packages/agent/scripts/classifier-eval.ts
```

The thresholds in `decideReply` and `decideOverlap` were set against the first set. The
held-out set was written afterwards and is there to catch over-fitting: when a real call goes
wrong, add the line as a case before touching a threshold. `jev-latest` is an alias, so pin
`CLASSIFIER_MODEL` to a version if you tune closely.
