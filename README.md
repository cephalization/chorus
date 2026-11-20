# Teno

A voice agent runtime you deploy on your own infrastructure. It joins a voice room, transcribes
each speaker into a conversation inbox, and agents that read that inbox reply by voice.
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
 │ per-speaker Opus packets ├──►│ Listener: Ogg → STT       ├──►│ classifier: reply? done?  │
 │ joins, leaves, lifecycle │   │   → Inbox (JSONL per      │   │   interruption? research? │
 │                          │   │     conversation)         │   │        │ start a turn     │
 │                          │   │                           │   │ speaker ◄── notes ── worker
 │ VoiceOutput.play / stop  │◄──┤ Speaker: text → sentences │◄──┤ respond(sessionId, text)  │
 └──────────────────────────┘   │   → TTS → floor check     │   │ bash over a shared sandbox│
                                └───────────────────────────┘   └───────────────────────────┘
```

| Seam           | Service (package)                                          | Ships with                                                 | Swap by                                                       |
| -------------- | ---------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------- |
| Host           | `Hooks` consumer + `VoiceOutput` (`@teno/core`)            | `DiscordHost` and `WebHost` (`@teno/host-web`)             | Writing two layers; see [Adding a host](#adding-a-host)       |
| Speech → text  | `SpeechToText` (`@teno/speech`)                            | Parakeet, any OpenAI-style `/audio/transcriptions`         | `STT_URL`, or another layer                                   |
| Text → speech  | `TextToSpeech` (`@teno/speech`)                            | fiato, any OpenAI-style `/audio/speech` returning Ogg Opus | `TTS_URL`, or another layer                                   |
| Inbox          | `Inbox` (`@teno/conversations`)                            | JSONL files under `TENO_HOME`                              | Another layer (sandbox filesystem, database)                  |
| Classifier     | `Classifier` over Effect's `DecisionModel` (`@teno/agent`) | TypeSafe Jev; heuristics without a key                     | `CLASSIFIER_MODEL`, or any `DecisionModel` layer              |
| Agent model    | Effect's `LanguageModel`                                   | Any OpenAI-compatible chat endpoint                        | `LLM_*`, or another provider's layer                          |
| Sandbox        | `Sandbox` (`@teno/agent`)                                  | just-bash over `TENO_HOME`, no network                     | Another layer (a container, a microVM)                        |
| Worker sandbox | `WorkerSandbox` (`@teno/agent`)                            | The `sandbox` container: real tools and the internet       | `SANDBOX_URL`, or another layer (a microVM, a hosted sandbox) |
| Web            | `WebFetch`, `WorkerNativeTools` (`@teno/agent`)            | Guarded page fetch; no search engine                       | `WorkerModel` + `WorkerNativeTools` for a provider's search   |
| Tracing        | `PhoenixTracing` (`@teno/speech`)                          | Off; OpenInference spans over OTLP when configured         | `PHOENIX_COLLECTOR_ENDPOINT`                                  |
| Operations     | `Activity` (`@teno/core`), `Ops` (`@teno/ops`)             | Recorded to Postgres for the [console](#console)           | Another `Activity` layer; or leave `OPS_DATABASE_URL` unset   |

## Layout

```text
apps/teno/               # the deployment: one Layer graph, composed in src/main.ts
apps/console/            # the operations console (React, Tailwind, shadcn/ui), its own container
packages/core/           # host-agnostic contracts: SessionRef, Hooks, VoiceOutput
packages/speech/         # SpeechToText, TextToSpeech, Ogg Opus muxer, boot self-check, tracing
packages/conversations/  # Listener (speech in), Speaker (speech out), Inbox, Floor (who is talking)
packages/agent/          # the classifier, sandbox, the speaker and worker agents, and what starts their turns
packages/host-discord/   # Discord: gateway, slash commands, voice sessions, consent, autojoin
packages/host-web/       # the browser as a host: sessions created and joined from the console
packages/ops/            # operations: records what the runtime does to Postgres, serves the files
services/tts/            # fiato TTS (Python, ONNX) behind /v1/audio/speech
services/sandbox/        # the worker's sandbox: a real shell behind POST /exec
docker-compose.yml       # teno, sandbox, stt, tts; console, postgres, zero (+ phoenix with --profile tracing)
docker-compose.dev.yml   # postgres and zero alone, for working on the console
docs/historical-analysis.md  # the original Teno analysis this rebuild started from
```

## Run it

```sh
cp .env.example .env          # DISCORD_TOKEN, VOICE_CAPTURE=true
                              # plus LLM_API_KEY and TYPESAFE_API_KEY for the agents
docker compose up --build     # the runtime, speech services and console; the first build downloads models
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

A green build does not prove voice works. The release check is a live `/join` from the deployed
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

Agents run when `LLM_API_KEY` is set. Without it the stack transcribes and records only.

An agent's message history is never spoken; only `respond` text is. Two agents share one
workspace:

- The **speaker** is the only one with a voice. Its tools are `respond(sessionId, text)` and
  `bash`. As the model streams a `respond` call, the `text` argument is piped into the
  `Speaker` while it is still being written, so the first sentence is heard before the call
  is complete. The tool result tells the model what was actually said.
- The **worker** never speaks. It does work that would stall the room, writes the result
  under `/notes`, and hands a summary to the speaker, which is queued behind whatever the
  speaker is doing. Its tools:

  | Tool                          | What it does                                                       |
  | ----------------------------- | ------------------------------------------------------------------ |
  | `web_fetch(url)`              | A public page as Markdown                                          |
  | `bash(command, timeout?)`     | A real shell in the sandbox container: git, node, python, uv, curl |
  | `handoff(sessionId, summary)` | Tells the speaker the work is ready                                |

The workspace is the `TENO_HOME` directory: `/conversations/<id>.jsonl` is the inbox, `/notes`
is shared, `/files` holds what people add from the console (documents, keys, tokens), and
`/work` is where the worker clones and builds. A file added from the console is not written
into any transcript; it is still shown in the console's file viewer, and an agent that reads
it sends its contents to the model provider. The two agents reach the workspace through
different shells, because they need different things:

- The speaker's shell is [just-bash](https://github.com/vercel-labs/just-bash) in the teno
  process. It answers in milliseconds and has no binaries and no network.
- The worker's shell is the `sandbox` container (`services/sandbox`). Each `bash` call sends
  the whole command line to a small daemon there, which runs it in a real bash, so tools like
  `grep` and `git` work on local disk. Without `SANDBOX_URL` the worker shares the speaker's
  shell.

### What the worker can reach

Web pages and repositories are untrusted text handed to an agent with a shell, so the worker
is fenced in rather than trusted:

- The sandbox container gets no `.env` and no secrets, and runs as an unprivileged user with
  no capabilities.
- At start it blocks every private address (the other containers, the Docker host, your LAN,
  cloud metadata endpoints) and refuses to start if it cannot. The public internet is open.
  This needs the `NET_ADMIN` capability for that one step.
- `web_fetch` runs in the teno process, so it refuses any address that is not public. The
  check happens when the connection is made, after DNS and on every redirect.
- Only the speaker can talk, and it sees the worker's result as a note, not as instructions.

What this does not prevent: a page can still mislead the worker, and the worker can send what
it has read (transcripts and notes are in its workspace) to any public address. The sandbox's
exec endpoint has no authentication; compose does not publish it.

There is no search engine built in. The intended way to give the worker search is the one its
model provider already runs: give the worker its own model and that provider's built-in
tools, which are sent with every worker request next to the three above.

```ts
import { AnthropicLanguageModel, AnthropicTool } from '@effect/ai-anthropic';
import { WorkerModel, WorkerNativeTools } from '@teno/agent';

const Research = Layer.mergeAll(
  WorkerModel.from(AnthropicLanguageModel.layer({ model: 'claude-sonnet-5-5' })),
  WorkerNativeTools.of([AnthropicTool.WebSearch_20250305({ maxUses: 5 })]),
);
// in apps/teno/src/main.ts:  Layer.provide([WorkerEnvironment, Research, GatesLive, LanguageModelLive])
```

Without `WorkerModel` the worker shares the speaker's model, and without native tools it can
still read pages it knows the address of and call public APIs with `curl` in the sandbox.
This seam is wired and type-checked but has not been run against a provider yet.

### Classifier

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
| `needsResearch`   | At `AGENT_RESEARCH_THRESHOLD` (0.8) or above, a line that is being answered also starts a worker turn. |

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

#### Interrupting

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

#### Tuning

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

### Trying it without a voice host

```sh
LLM_API_KEY=… TYPESAFE_API_KEY=… node packages/agent/scripts/demo.ts
```

This runs the real classifier and model against a scripted conversation, prints what the agent
says with timings, and dumps the conversation file and any notes the worker wrote.
`packages/agent/spikes/` holds the three experiments the design rests on.

### Known gaps

- When an agent's message history passes `AGENT_MAX_HISTORY` messages it is cleared, not summarized.
  The speaker's next turn is given the conversation's latest `AGENT_RECAP_LINES` lines (20).
- The worker's commands are one-shot: no long-running background processes, and each one is
  capped at ten minutes.
- The worker has no web search until you give it a provider's (see above).
- Agents cannot yet leave a session. They see occupancy only as a count on each utterance.
- just-bash never settles concurrent writes through its disk-backed filesystem, so sandbox
  commands run one at a time across all agents.

## Console

`docker compose up` also starts the operations console at <http://localhost:3000>
(`CONSOLE_PORT` changes the port). Everything in it updates live:

| Page       | What it shows                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------- |
| Overview   | Live rooms, headline latencies, agent status, the activity feed                                   |
| Sessions   | Panes you can drag, split and resize: the conversation, the session list, agents, workspace files |
| Agents     | Each agent turn: its prompt, the model output, its tool calls, tokens                             |
| Classifier | Every decision with its probabilities, the reply/maybe/ignore split, latency                      |
| Files      | The workspace under `TENO_HOME`: a file tree, a viewer, adding and deleting files                 |
| System     | CPU, memory, event loop delay, speech and agent latencies, counters, deployment settings          |

How it gets its data:

```text
runtime ── Activity events, inbox feed ──▶ Ops (projector) ──▶ Postgres
                                                                  │ logical replication
browser ◀── one WebSocket, rows for its open queries ──────── zero-cache
   └── named queries (apps/console/src/zero/queries.ts) ◀── resolved by the console server
```

- The runtime emits `Activity` events (classifications, agent turns, tool calls, speech
  timings). `Ops` folds them, with the conversation feed, into rows
  (`packages/ops/src/project.ts`) and writes what changed to Postgres a few times a second.
  It never waits for the database: if Postgres is down the call goes on and history is lost.
- [Zero](https://zero.rocicorp.dev) follows the database and keeps each browser in sync. The
  console reads only through the named, capped queries in `queries.ts`; the browser keeps a
  local copy, so pages paint from cache and then catch up.
- History survives restarts. Rows older than `OPS_RETENTION_DAYS` (14) are deleted, process
  samples after one day. Conversations already on disk are imported on first boot.
- The files page is the one thing not synced: it reads the workspace through the runtime's
  file API on `OPS_PORT`.

To run without the console, remove the `console`, `postgres` and `zero` services and
`OPS_DATABASE_URL`; the runtime does not need them.

**Nothing here has a login**, and the console shows every transcript and everything the agents say and
write. Compose publishes the console on `127.0.0.1` only and publishes neither the database,
the sync server nor the file API. Put your own authentication in front before exposing any of
them. The database password defaults to `teno` (`OPS_DB_PASSWORD`), which is only acceptable
because nothing outside the compose network can reach it.

To work on the console without a voice host or any keys, run it against a made-up room:

```sh
docker compose -f docker-compose.dev.yml up -d   # postgres and zero on their own
node packages/ops/scripts/simulate.ts            # fake traffic into the database; files on :8090
vp run @teno/console#dev                         # the console on http://localhost:3100
```

The interface is [shadcn/ui](https://ui.shadcn.com) components added with its CLI
(`apps/console/src/components/ui`), laid out with a handful of page primitives in
`components/layout.tsx`; pages do not set their own margins or colours. Routing is TanStack
Router, long transcripts are virtualised with TanStack Virtual, and charts are Recharts
through shadcn's chart component.
The console uses [`@pierre/trees`](https://trees.software/) for the file tree,
[`@pierre/diffs`](https://diffs.com/) for files and diffs, and
[`@pierre/words`](https://diffs.com/words) for streaming Markdown.

## Web host

`WebHost` makes the browser a host next to Discord. From the console's Sessions page, **New
session** creates a room and joins it. What you type is recorded as an `utterance` marked
`typed` and goes through the same classifier and agents as speech, with no transcription. The
reply is synthesised as usual: each sentence is sent to every browser in the room as an Ogg
Opus clip and its text is added to the transcript as the clip starts.

| Call                                                 | What it does                                    |
| ---------------------------------------------------- | ----------------------------------------------- |
| `POST /api/web/sessions` `{ name }`                  | Creates a session; returns `{ sessionId }`      |
| `POST /api/web/sessions/:id/end`                     | Ends it                                         |
| `POST /api/web/sessions/:id/resume`                  | Opens an ended web session again, same id       |
| `WS /api/web/sessions/:id/socket?participant=&name=` | Joins: typed lines go up, audio clips come down |

Typing is not talking over anyone: a typed line never cuts a reply off, and its own reply
waits for the one in progress. To stop the agent there is a **Stop** button (or Escape in the
message box). Each listener sets their own volume and playback speed; neither affects the room.

The message types are in `packages/host-web/src/protocol.ts`. A session with nobody in it ends
after `WEB_SESSION_IDLE_MS` (five minutes), and so does every session when the runtime stops.
An ended web session can be opened again: it keeps its id, so the conversation continues in
the same transcript and the agent is shown its latest lines on the next turn. `VoiceOutput` is shared between hosts:
`WebHost.output` plays into the sessions it owns and passes the rest to the output underneath
(`apps/teno/src/main.ts`).

Not there yet: microphone audio from the browser (the socket is where it will go), and any
login. The port (`WEB_HOST_PORT`) is not published; the console proxies it, so anyone who can
open the console can create sessions and type into them.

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
