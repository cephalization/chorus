# Teno

A voice agent runtime you deploy on your own infrastructure. It joins a voice room, hears each
speaker, writes what they said to a conversation inbox, and agents that read that inbox speak back.
Discord is the host that ships in the template; the runtime does not depend on it.

Built on [Effect](https://effect.website) 4. Every swappable part is an Effect layer, and the
whole deployment is composed in one file: [`apps/teno/src/main.ts`](./apps/teno/src/main.ts).

> **Status.** The host, speech, and conversation layers come from a Discord bot that ran in
> production. The agents are new: they pass their tests and an end-to-end run against real
> models with a simulated room, but have not yet been in a live call.

## How it fits together

```text
  host (Discord, or your own)          conversations                      agents
 ┌──────────────────────────┐   ┌───────────────────────────┐   ┌───────────────────────────┐
 │ per-speaker Opus packets ├──►│ Listener: Ogg → STT       ├──►│ gates: reply? finished?   │
 │ joins, leaves, lifecycle │   │   → Inbox (JSONL per      │   │   interruption? research? │
 │                          │   │     conversation)         │   │        │ wake             │
 │                          │   │                           │   │ speaker ◄── notes ── worker
 │ VoiceOutput.play / stop  │◄──┤ Speaker: text → sentences │◄──┤ respond(sessionId, text)  │
 └──────────────────────────┘   │   → TTS → floor gate      │   │ bash over a shared sandbox│
                                └───────────────────────────┘   └───────────────────────────┘
```

| Seam          | Service (package)                                     | Ships with                                                 | Swap by                                                 |
| ------------- | ----------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------- |
| Host          | `Hooks` consumer + `VoiceOutput` (`@teno/core`)       | `DiscordHost` (`@teno/host-discord`)                       | Writing two layers; see [Adding a host](#adding-a-host) |
| Speech → text | `SpeechToText` (`@teno/speech`)                       | Parakeet, any OpenAI-style `/audio/transcriptions`         | `STT_URL`, or another layer                             |
| Text → speech | `TextToSpeech` (`@teno/speech`)                       | fiato, any OpenAI-style `/audio/speech` returning Ogg Opus | `TTS_URL`, or another layer                             |
| Inbox         | `Inbox` (`@teno/conversations`)                       | JSONL files under `TENO_HOME`                              | Another layer (sandbox filesystem, database)            |
| Gates         | `Gates` over Effect's `DecisionModel` (`@teno/agent`) | TypeSafe Jev; heuristics without a key                     | `GATE_MODEL`, or any `DecisionModel` layer              |
| Agent model   | Effect's `LanguageModel`                              | Any OpenAI-compatible chat endpoint                        | `LLM_*`, or another provider's layer                    |
| Sandbox       | `Sandbox` (`@teno/agent`)                             | just-bash over `TENO_HOME`, no network                     | Another layer (a container, a microVM)                  |
| Tracing       | `PhoenixTracing` (`@teno/speech`)                     | Off; OpenInference spans over OTLP when configured         | `PHOENIX_COLLECTOR_ENDPOINT`                            |
| Operations    | `Activity` (`@teno/core`), `Ops` (`@teno/ops`)        | An HTTP API on `OPS_PORT` and the [console](#console)      | Another `Activity` layer; or leave `OPS_PORT` unset     |

## Layout

```text
apps/teno/               # the deployment: one Layer graph, composed in src/main.ts
apps/console/            # the operations console (React, Tailwind, shadcn/ui), its own container
packages/core/           # host-agnostic contracts: SessionRef, Hooks, VoiceOutput
packages/speech/         # SpeechToText, TextToSpeech, Ogg Opus muxer, boot self-check, tracing
packages/conversations/  # Listener (ears), Speaker (mouth), Inbox, Floor (who is talking)
packages/agent/          # gates, sandbox, the speaker and worker agents, and what wakes them
packages/host-discord/   # Discord: gateway, slash commands, voice sessions, consent, autojoin
packages/ops/            # the operations API: live state, events, and the agents' files
services/tts/            # fiato TTS (Python, ONNX) behind /v1/audio/speech
docker-compose.yml       # teno + console + stt + tts (+ phoenix with --profile tracing)
docs/historical-analysis.md  # the original Teno analysis this rebuild started from
```

## Run it

```sh
cp .env.example .env          # DISCORD_TOKEN, VOICE_CAPTURE=true
                              # plus LLM_API_KEY and TYPESAFE_API_KEY for the agents
docker compose up --build     # teno, console, stt (Parakeet) and tts (fiato); the first build downloads models
```

Then open the [console](#console) at <http://localhost:3000>.

Nothing needs a public port: Discord voice is outbound WebSocket and UDP. Conversations are
written to the `teno-data` volume at `/data/conversations/`. On boot, teno synthesizes a line
and transcribes it back, and logs `speech pipeline ok` when both speech services work.

Slash commands register themselves on boot in every server the bot is in (and when it is
invited to a new one), so there is nothing to run by hand.

Then in Discord: join a voice channel and run `/join`. Everyone in the call is heard by
default; anyone can opt out with `/consent enabled:false`.

### Without Docker

```sh
vp install                 # pnpm under the hood; Node is pinned by .node-version
pnpm dev                   # node --watch, reads .env; set STT_URL / TTS_URL to reachable services
vp check && vp test        # format, lint, typecheck, then tests
```

Node 26 runs the TypeScript sources directly; there is no build step.

### Other platforms

The compose file is the reference topology: one long-running `teno` container, two stateless
speech services on a private network, and one volume. On a platform such as Railway, deploy
`Dockerfile` and `services/tts/Dockerfile` as separate services and set `STT_URL` and `TTS_URL`
to their private addresses. Run exactly one `teno` replica, with no sleep and no scale-to-zero.

A green build does not prove voice works. The release gate is a live `/join` from the deployed
service.

## Conversations

Each voice session gets one append-only file, `conversations/<sessionId>.jsonl`. A session id is
new on every join. `t` is epoch milliseconds.

```jsonl
{"type":"session_started","t":1763560000000,"host":"discord","roomId":"…","spaceId":"…"}
{"type":"participant_joined","t":1763560004100,"participantId":"…","name":"Sam"}
{"type":"utterance","t":1763560009200,"speakerId":"…","speaker":"Sam","text":"What time is it?","voicedMs":1180}
{"type":"said","t":1763560011000,"text":"It is noon.","interrupted":true}
{"type":"session_ended","t":1763560300000,"reason":"left"}
```

- `utterance` is one speaker's speech between pauses, as transcribed. Expect recognition errors.
- `said` is what the agent actually spoke aloud. `interrupted` marks speech that was cut off.
- Clips that are not speech never reach the file: sounds under `VOICE_MIN_SPEECH_MS`, a lone
  filler word from a short clip, the agent's own voice echoing back, and anything the
  recognizer cannot turn into words.

`Speaker.say(sessionId, text)` speaks in a session. It accepts a string or a stream of text
deltas, starts on the first complete sentence, and keeps two syntheses in flight. Its first
word waits for a gap in the conversation. If someone keeps talking for `VOICE_YIELD_MS`, the
speech is dropped and the result says who took the floor. If no gap comes within
`VOICE_FLOOR_WAIT_MS`, it speaks anyway. A speaker whose last clip was noise does not hold the
floor, so an open microphone cannot silence the agent. `Speaker.stop(sessionId)` cuts speech
off immediately.

Tuning: `VOICE_END_SILENCE_MS` (700), `VOICE_MIN_SPEECH_MS` (600), `VOICE_FILLER_MAX_MS` (1200),
`VOICE_MAX_SPEECH_MS` (30000), `VOICE_ECHO_RATIO` (0.6), `VOICE_YIELD_MS` (1200, 0 = off),
`VOICE_FLOOR_WAIT_MS` (6000), `VOICE_HARD_BARGE_IN_MS` (0 = off).

## Agents

Agents run when `LLM_API_KEY` is set. Without it the stack listens and records only.

An agent's message history is its private monologue; nobody hears it. Two agents share one
sandbox:

- The **speaker** is the only one with a voice. Its tools are `respond(sessionId, text)` and
  `bash`. As the model streams a `respond` call, the `text` argument is piped into the
  `Speaker` while it is still being written, so the first sentence is heard before the call
  is complete. The tool result tells the model what was actually said.
- The **worker** never speaks. Its tools are `bash` and `handoff(sessionId, summary)`. It does
  work that would stall the room, writes the result under `/notes`, and hands a summary to the
  speaker, which is queued behind whatever the speaker is doing.

The sandbox is the `TENO_HOME` directory seen through a shell: `/conversations/<id>.jsonl` is
the inbox and `/notes` is shared. It runs [just-bash](https://github.com/vercel-labs/just-bash)
in process: no binaries, no network, and no access outside that directory.

### Gates

No agent is woken by a raw transcript line. Each new utterance first goes through one
request of atomic yes/no questions, which returns probabilities and generates no text. Each
question asks about one thing, and code combines the answers:

| Question          | Used for                                                                                             |
| ----------------- | ---------------------------------------------------------------------------------------------------- |
| `namesAgent`      | Is the agent called by name? Catches what speech-to-text mangled; an exact match is checked in code. |
| `toAgent`         | Is the line spoken to the agent?                                                                     |
| `toSomeoneElse`   | Is it spoken to another person? At 0.6 or above the line is ignored unless the agent is named.       |
| `expectsResponse` | Does it ask for an answer or action? Below 0.5 ("okay", "thanks", a reaction) the line is ignored.   |
| `answersAgent`    | Does it answer a question the agent asked? Counts as something to respond to.                        |
| `onAgentTopic`    | Is it about what the agent just said? Separates a follow-up from people changing the subject.        |
| `complete`        | Did the speaker finish? Below 0.5, the first word is held `AGENT_INCOMPLETE_WAIT_MS` (1000).         |
| `needsResearch`   | At `AGENT_RESEARCH_THRESHOLD` (0.8) or above, a line that is being answered also wakes the worker.   |

The outcome is one of three, following the 0.7 / 0.3 bands TypeSafe recommends:

- **reply**: wake the speaker. The agent was named, or the line is clearly for it and either
  continues its exchange or the host says the two are alone.
- **maybe**: wake the speaker with a warning that the line is probably not for it, and let it
  stay silent. An unnamed line that seems meant for the agent when other people are present.
  The worker is never woken for these.
- **ignore**: wake nobody. This includes an unnamed, off-topic line from someone other than
  the person the agent was just answering: that is people talking to each other.

"Engaged" means the agent spoke within `AGENT_ENGAGED_WINDOW_MS` (45000). Whether the speaker
is alone with the agent comes from the host and is recorded on each utterance; it is never
asked of the model. A newer line that is not ignored replaces a reply still pending for that
conversation.

When someone speaks over the agent, two questions decide: does it want the agent to stop
(`wantsStop`), and is it aimed at the agent (`toAgent`)? Speech stops only when the first is
0.7 or above and the second 0.4 or above, so "mm-hmm" and a remark to someone else do not
cut it off.

The questions are defined with Effect's `Decision` module and answered by whatever
`DecisionModel` layer is provided. The template uses
[TypeSafe Jev](https://docs.typesafe.ai/introduction) through `@effect/ai-typesafe`; a turn
request measured about 85 ms at the median and 130 ms at the 95th percentile. A gate that
fails or takes longer than two seconds falls back to heuristics, and so does everything when
`TYPESAFE_API_KEY` is unset: the agent then replies only when called by name.

#### Tuning

`packages/agent/scripts/gate-cases.ts` holds labelled conversation snippets, and
`gate-eval.ts` runs them through the live gates and prints every probability beside the
decision:

```sh
TYPESAFE_API_KEY=… REPEATS=3 node packages/agent/scripts/gate-eval.ts
TYPESAFE_API_KEY=… HELD_OUT=1 node packages/agent/scripts/gate-eval.ts
```

The thresholds in `decideReply` and `decideOverlap` were set against the first set. The
held-out set was written afterwards and is there to catch over-fitting: when a real call goes
wrong, add the line as a case before touching a threshold. `jev-latest` is an alias, so pin
`GATE_MODEL` to a version if you tune closely.

### Trying it without a voice host

```sh
LLM_API_KEY=… TYPESAFE_API_KEY=… node packages/agent/scripts/demo.ts
```

This runs the real gates and model against a scripted conversation, prints what the agent
says with timings, and dumps the conversation file and any notes the worker wrote.
`packages/agent/spikes/` holds the three experiments the design rests on.

### Known gaps

- When the monologue passes `AGENT_MAX_HISTORY` messages it is cleared, not summarized.
- The worker has no network, so it can only work from the transcripts and notes.
- Agents cannot yet leave a session. They see occupancy only as a count on each utterance.
- just-bash never settles concurrent writes through its disk-backed filesystem, so sandbox
  commands run one at a time across all agents.

## Console

`docker compose up` also starts the operations console at <http://localhost:3000>
(`CONSOLE_PORT` changes the port). It is a separate container that only talks to teno's
operations API, and everything in it updates live:

| Page     | What it shows                                                                                    |
| -------- | ------------------------------------------------------------------------------------------------ |
| Overview | Live rooms with their transcripts, headline latencies, agent status, the activity feed           |
| Sessions | Every conversation, live or from disk, with the gate's verdict on each line ("why")              |
| Agents   | Each agent's monologue turn by turn: what woke it, what it thought, its tool calls, tokens       |
| Gates    | Every gate decision with its probabilities, the reply/maybe/ignore split, gate latency           |
| Files    | The workspace under `TENO_HOME`: a file tree, a viewer, and what changed since you opened a file |
| System   | CPU, memory, event loop delay, speech and agent latencies, counters, deployment settings         |

How it gets its data: the runtime emits `Activity` events (gate verdicts, agent turns, tool
calls, speech timings). `Ops.activity` folds them, together with the conversation feed, into
one state object with a plain reducer (`packages/ops/src/state.ts`). `Ops.server` serves that
state on `OPS_PORT` as a snapshot followed by server-sent events, and the console folds the
same events with the same reducer. The state lives in memory and starts empty on each boot;
conversations and files are read from disk.

**The console and the operations API have no login**, and they show everything the agents
hear, say and write. Compose publishes the console on `127.0.0.1` only and does not publish
the API at all. Put your own authentication in front before exposing either.

To work on the console without a voice host or any keys, run it against a made-up room:

```sh
node packages/ops/scripts/simulate.ts        # the operations API on :8090, with fake traffic
vp run @teno/console#dev                     # the console on http://localhost:3000
```

The console uses [`@pierre/trees`](https://trees.software/) for the file tree,
[`@pierre/diffs`](https://diffs.com/) for files and diffs, and
[`@pierre/words`](https://diffs.com/words) for streaming Markdown.

## Discord host

- Scopes: `bot applications.commands`. Never Administrator.
- Privileged intent: **Message Content** (toggle in the developer portal).
- Permissions: View Channel, Send Messages, Connect, Speak. Invite URL:
  `https://discord.com/oauth2/authorize?client_id=<APP_ID>&scope=bot+applications.commands&permissions=3148800`

| Command              | Behavior                                                                                     |
| -------------------- | -------------------------------------------------------------------------------------------- |
| `/join`              | Joins your current voice channel. Idempotent; switching channels ends the old session first. |
| `/leave`             | Leaves. You must be in the channel or have Move Members.                                     |
| `/consent enabled:`  | Opts you in or out of voice processing. Revoking stops any capture in flight.                |
| `/autojoin enabled:` | Follows you into voice channels, unless the bot is in a call with other people.              |
| `/status`            | Release, session state, your consent, and content-free counters.                             |

- Capture needs `VOICE_CAPTURE=true` and consent. `AUTO_CONSENT` defaults to `true`, which
  suits a personal assistant in a server you run: everyone is opted in and
  `/consent enabled:false` opts out. For a bot installed in other people's servers, set
  `AUTO_CONSENT=false` so nobody is heard until they run `/consent enabled:true`. Audio from
  someone who has not consented is never subscribed.
- Each speaker gets their own stream: at most 10 per guild, with about one second of queue
  before the stream is dropped as a gap.
- Voice uses `@discordjs/voice` with DAVE end-to-end encryption through `@snazzah/davey`. The
  image build fails if the native binding cannot load.
- The bot verifies its token over REST at boot and exits on failure.
- Consent and sessions are in memory and are lost on restart. `/status` reports a session that
  ended unexpectedly. Autojoin preferences persist in `TENO_HOME/hosts/discord/autojoin.json`.
- Message content is never logged. Text messages reach `Hooks.onMessage`; nothing consumes
  them yet, so agents do not see text chat.
- During a redeploy the old process may briefly overlap the new one. For side-effecting
  changes, deploy with `ACTIONS_ENABLED=false`, confirm the old process exited, then enable it.

## Adding a host

A host is two layers, so that features can sit between them:

1. A layer that **provides `VoiceOutput`**: `play(sessionId, oggOpus)`, `stop(sessionId)`,
   `isPlaying(sessionId)`.
2. A layer that **consumes `Hooks`** and calls it as things happen: `onSessionStart`,
   `onVoiceStream` (one call per utterance, with a stream of raw Opus packets), `onParticipantJoin`,
   `onParticipantLeave`, `onSessionEnd`, `onMessage`.

Then compose them the way `main.ts` does:

```ts
export const app = MyHost.layer.pipe(
  Layer.provideMerge(Conversations),
  Layer.provideMerge(MyHost.output),
);
```

The contracts are in [`packages/core/src/index.ts`](./packages/core/src/index.ts).
`packages/host-discord/src/sessions.ts` and `playback.ts` are the reference implementation.
A session id must be unique per connection, and the host owns consent, capture limits, and
teardown. Cancellation is Effect interruption throughout.

## Background

[`docs/historical-analysis.md`](./docs/historical-analysis.md) is the analysis of the original
Teno that this repository began with. Its findings about the old system stand. Where its stack
proposals (Postgres, a web dashboard, a jobs service) differ from this README, this README
describes what exists.
