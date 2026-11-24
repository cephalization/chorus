# Teno

A voice agent runtime you deploy on your own infrastructure. It joins a voice room, transcribes
each speaker into a conversation inbox, and agents that read that inbox reply by voice.
Two hosts ship in the template: sessions in the browser, with typing and group voice calls,
and Discord voice channels. The runtime depends on neither.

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

| Seam           | Service (package)                                          | Ships with                                                                                   | Swap by                                                       |
| -------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Host           | `Hooks` consumer + `VoiceOutput` (`@teno/core`)            | `DiscordHost` and `WebHost` (`@teno/host-web`)                                               | Writing two layers; see [Adding a host](#adding-a-host)       |
| Speech → text  | `SpeechToText` (`@teno/speech`)                            | Parakeet, any OpenAI-style `/audio/transcriptions`                                           | `STT_URL`, or another layer                                   |
| Text → speech  | `TextToSpeech` (`@teno/speech`)                            | fiato, any OpenAI-style `/audio/speech` returning Ogg Opus                                   | `TTS_URL`, or another layer                                   |
| Inbox          | `Inbox` (`@teno/conversations`)                            | JSONL files under `TENO_HOME`                                                                | Another layer (sandbox filesystem, database)                  |
| Classifier     | `Classifier` over Effect's `DecisionModel` (`@teno/agent`) | TypeSafe Jev; heuristics without a key                                                       | `CLASSIFIER_MODEL`, or any `DecisionModel` layer              |
| Agent models   | `AgentModels` (`@teno/agent`)                              | Anthropic, a Claude subscription, OpenAI, OpenRouter, Gemini, any OpenAI-compatible endpoint | The console's Settings; see [Models](#models)                 |
| Sandbox        | `Sandbox` (`@teno/agent`)                                  | just-bash over `TENO_HOME`, no network                                                       | Another layer (a container, a microVM)                        |
| Worker sandbox | `WorkerSandbox` (`@teno/agent`)                            | The `sandbox` container: real tools and the internet                                         | `SANDBOX_URL`, or another layer (a microVM, a hosted sandbox) |
| Web            | `WebFetch` (`@teno/agent`), the provider's web search      | Guarded page fetch; search on Anthropic, Claude and OpenAI                                   | The web search switch in Settings                             |
| Tracing        | `PhoenixTracing` (`@teno/speech`)                          | Off; OpenInference spans over OTLP when configured                                           | `PHOENIX_COLLECTOR_ENDPOINT`                                  |
| Operations     | `Activity` (`@teno/core`), `Ops` (`@teno/ops`)             | Recorded to Postgres for the [console](#console)                                             | Another `Activity` layer; or leave `OPS_DATABASE_URL` unset   |

## Layout

```text
apps/teno/               # the deployment: one Layer graph, composed in src/main.ts
apps/console/            # the console (React, Tailwind, shadcn/ui) and its sign-in server, its own container
packages/core/           # host-agnostic contracts: SessionRef, Hooks, VoiceOutput, model choice
packages/speech/         # SpeechToText, TextToSpeech, Ogg Opus muxer, boot self-check, tracing
packages/conversations/  # Listener (speech in), Speaker (speech out), Inbox, Floor (who is talking)
packages/agent/          # the classifier, sandbox, the speaker and worker agents, and what starts their turns
packages/host-discord/   # Discord: gateway, slash commands, voice sessions, consent, autojoin
packages/host-web/       # the browser as a host: sessions with typing and voice calls, from the console
packages/ops/            # operations: records what the runtime does to Postgres, serves the files
services/tts/            # fiato TTS (Python, ONNX) behind /v1/audio/speech
services/sandbox/        # the worker's sandbox: a real shell behind POST /exec
docker-compose.yml       # teno, sandbox, stt, tts; console, postgres, zero (+ phoenix with --profile tracing)
docker-compose.dev.yml   # postgres and zero alone, for working on the console
docs/historical-analysis.md  # the original Teno analysis this rebuild started from
```

## Run it

```sh
cp .env.example .env          # a model provider's key (ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN,
                              # OPENAI_API_KEY, …) and TYPESAFE_API_KEY for the classifier;
                              # DISCORD_TOKEN only if you want Discord
docker compose up --build     # the runtime, speech services and console; the first build downloads models
```

Then open the [console](#console) at <http://localhost:3000> and make the first account, which
owns the deployment. Create a session there to type or talk with the agent.

Nothing needs a public port: Discord voice is outbound WebSocket and UDP. Conversations are
written to the `teno-data` volume at `/data/conversations/`. On boot, teno synthesizes a line
and transcribes it back, and logs `speech pipeline ok` when both speech services work.

With `DISCORD_TOKEN` set, slash commands register themselves on boot in every server the bot is
in (and when it is invited to a new one), so there is nothing to run by hand.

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

Agents run when at least one [model provider](#models) has a key. Without one the stack
transcribes and records only.

An agent's message history is never spoken; only `respond` text is. Two agents share one
workspace:

- The **speaker** is the only one with a voice. Its tools are `respond(sessionId, text)` and
  `bash`. As the model streams a `respond` call, the `text` argument is piped into the
  `Speaker` while it is still being written, so the first sentence is heard before the call
  is complete. The tool result tells the model what was actually said.
- The **worker** never speaks. It does work that would stall the room, writes the result
  under `/notes`, and hands a summary to the speaker, which is queued behind whatever the
  speaker is doing. Its tools:

  | Tool                          | What it does                                                     |
  | ----------------------------- | ---------------------------------------------------------------- |
  | web search                    | The provider's own, when it has one and the switch is on         |
  | `web_fetch(url)`              | A public page as Markdown                                        |
  | `bash(command, timeout?)`     | A real shell in the sandbox container: git, gh, node, python, uv |
  | `handoff(sessionId, summary)` | Tells the speaker the work is ready                              |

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

### Development work

The agents' prompts are written for software development: one person working alone, or the
owner and collaborators discussing, planning and pairing on a repository.

- **Repository.** A session can be about one GitHub repository. Set it in **New session**, or
  from the repository button in the session's header at any time, including after the
  session ended. It is recorded as a `repo` event in the conversation, and every speaker and
  worker turn for that session starts by naming it, so nobody has to say which repository is
  meant. `PUT /api/session-repo` with `{ sessionId, repo }` does the same for a session of
  any host.
- **Who decides.** Lines from the owner's account are marked `owner` in the conversation (on
  Discord, lines from the user in `DISCORD_OWNER_ID`). Anyone can ask for work. Settling a
  disagreement, anything that leaves the sandbox (a push, a pull request, an issue comment),
  and deleting work need the owner to have asked in that conversation. This is an
  instruction in the prompts, not a mechanism: nothing stops a model that ignores it.
- **Questions and changes.** A question is answered with a lookup or two. A change is made on
  a branch named for the task, checked with the repository's own tests and linters, and
  never committed to the default branch, force-pushed or merged. The worker pushes and opens
  a pull request only when the owner asked for the work to be delivered.
- **GitHub access.** Put a token in **Files** (`/files`); the worker passes it to `git` and
  `gh` for the command that needs it. Without one it stops at local commits.
- **Authorship.** Commits are authored as the owner, and collaborators who took part in the
  work are credited with `Co-authored-by` trailers. `/notes/people.md` holds each person's
  name, GitHub login and commit email. The worker reads it, looks for missing details in the
  repository's history and on GitHub, and asks for a detail it found to be confirmed before
  using it. You can write that file yourself to skip the asking.
- **Workspace care.** Every turn states the free space on the workspace's disk, marked low
  under `AGENT_DISK_LOW_GB` (default 10). The worker removes what it made itself (scratch
  files, worktrees, processes) when a task ends. Anything else that could go, such as stale
  checkouts, merged branches, large build output or a grown cache, it lists in its note with
  sizes, the speaker raises once, and it is removed only when the owner asks. Work that
  exists only in the workspace is named before it is deleted. Both agents are told to say
  plainly what they cannot do and what would make it possible.
- **Notes.** A task's result is `/notes/<conversation>.md`; long work keeps
  `/notes/<conversation>.progress.md`; decisions that matter in later sessions go in
  `/notes/repos/<owner>-<name>.md`, which the worker reads before working in that repository.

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

### Models

Each agent runs on a provider and model chosen in the console's Settings tab, and the choice
can be changed while the runtime is up. A provider can be chosen when its key is in the
runtime's environment; keys are never entered, stored or shown in the console.

| Provider            | Environment                          | Models offered                   | Web search |
| ------------------- | ------------------------------------ | -------------------------------- | ---------- |
| Anthropic API       | `ANTHROPIC_API_KEY`                  | The Claude 5 family              | Yes        |
| Claude subscription | `CLAUDE_CODE_OAUTH_TOKEN`            | The Claude 5 family              | Yes        |
| OpenAI              | `OPENAI_API_KEY`                     | The `gpt-6` models the key lists | Yes        |
| OpenRouter          | `OPENROUTER_API_KEY`                 | Any id, typed in                 | No         |
| Google Gemini       | `GOOGLE_API_KEY` or `GEMINI_API_KEY` | The Gemini 4 models              | No         |
| OpenAI-compatible   | `LLM_API_KEY`, `LLM_BASE_URL`        | What the endpoint lists          | No         |

- Any model id can be typed in when it is not in the list.
- Web search is on by default where the provider has one, for both agents, and has a switch
  per agent. The provider runs the search; results come back to the model as untrusted text.
  The speaker is told to use it only for a fact one search answers.
- A change applies from each agent's next turn. The agent then starts its messages over on the
  new model, with a recap of the conversation's latest lines.
- The choice is kept in `TENO_HOME/settings/models.json`. `SPEAKER_MODEL` and `WORKER_MODEL`
  (`provider/model`) set what a new deployment starts on.

**Claude subscription.** Anthropic's supported way to use a subscription from a program is
Claude Code, driven through the Claude Agent SDK. That is what this provider does: each agent
keeps one Claude Code process open, with the agent's own system prompt, its own tools served
from the runtime, every built-in Claude Code tool switched off except web search, and no
settings, memory or project files read. Make the token with `claude setup-token` on a machine
signed in to Claude Code and set it as `CLAUDE_CODE_OAUTH_TOKEN`. The plan is that of whoever
made the token: the deployment's owner running their own agents on their own machine, with
the people they invite adding to those agents' conversations. Nobody else signs in to Claude
and no one else's plan is used. Anthropic's terms do not allow offering a plan's login or
limits to other people as a product; for that, use an API key.
`node packages/agent/scripts/claude-code-check.ts` runs two turns on this machine's own
Claude Code login and prints what comes back.

Checked live so far: the Claude subscription provider (turns, streamed speech, web search) and
the OpenAI-compatible provider. The Anthropic API, OpenAI, OpenRouter and Gemini providers are
type-checked and share the tested agent loop, but have not been run against their services.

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
| Settings   | Which model each agent runs on, your name, and for the owner: accounts and the invite code        |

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
- The files and settings pages are not synced: they use the runtime's API on `OPS_PORT`,
  through the console.

To run without the console, remove the `console`, `postgres` and `zero` services and
`OPS_DATABASE_URL`; the runtime does not need them.

### Signing in

The console shows every transcript and everything the agents say and write, so nothing in it
is served without an account, including the sync connection and the runtime's API.

- The first account made is the owner. After that an account needs the invite code, which the
  owner reads and replaces in Settings. The owner can also remove accounts.
- Every account can open every session and file and change the models; only the owner manages
  people.
- Accounts are an email and a password ([Better Auth](https://better-auth.com)), kept in the
  `auth` schema of the operations database, which the sync server does not follow. Emails are
  not verified and there is no password reset yet: the owner removes the account and the
  person signs up again.
- Your account's name is your name in sessions. The console tells the runtime who each
  request and socket belongs to; the runtime's own ports (`OPS_PORT`, `WEB_HOST_PORT`) have no
  login and must stay unpublished, as they are in compose.

Compose publishes the console on `127.0.0.1` only. To let other people in, put HTTPS in front
of it (a reverse proxy, or a tunnel such as `tailscale serve`): browsers only give a page the
microphone over HTTPS or on localhost. Set `CONSOLE_URL` to that address if there is only
one. To share an address with other things, set `CONSOLE_BASE` to a path such as `/teno` and
route that path to the console; the proxy may pass the path through or cut it off. The database password defaults to `teno` (`OPS_DB_PASSWORD`), which is only acceptable
because nothing outside the compose network can reach it.

To work on the console without a voice host or any keys, run it against a made-up room:

```sh
docker compose -f docker-compose.dev.yml up -d   # postgres and zero on their own
node packages/ops/scripts/simulate.ts            # fake traffic into the database; files on :8090
vp run @teno/console#dev                         # the console on http://localhost:3100
```

The simulator has no browser sessions. For those, run the runtime itself beside the same two
services (`pnpm dev` with `OPS_DATABASE_URL`, `OPS_PORT=8090` and `WEB_HOST_PORT=8091` set).

The interface is [shadcn/ui](https://ui.shadcn.com) components added with its CLI
(`apps/console/src/components/ui`), laid out with a handful of page primitives in
`components/layout.tsx`; pages do not set their own margins or colours. Routing is TanStack
Router, long transcripts are virtualised with TanStack Virtual, and charts are Recharts
through shadcn's chart component.
The console uses [`@pierre/trees`](https://trees.software/) for the file tree,
[`@pierre/diffs`](https://diffs.com/) for files and diffs, and
[`@pierre/words`](https://diffs.com/words) for streaming Markdown.

## Web host

`WebHost` makes the browser a host next to Discord. In the console, **New session** creates a
room. Opening a session is being in its room: you can type straight away, and what you type is
recorded as an `utterance` marked `typed` and goes through the same classifier and agents as
speech, with no transcription. Replies are synthesised as usual, one Ogg Opus clip per
sentence, and each sentence's text is added to the transcript as its clip starts.

### Voice calls

Every session has one voice call, which anyone in the room can start or join with one button,
and leave again without leaving the room.

- People in the call hear each other and the agent. What they say is transcribed and handled
  like speech on any other host, including talking over the agent to stop it.
- **Who hears the agent.** With a call in progress, the people in it. With no call, someone
  who is alone in the room hears it without joining anything. With several people in the room
  and no call, nobody hears it; its replies still appear as text for everyone. The session
  says so when that is the case.
- A call belongs to the browser window, not to the tab it was started from: it carries on
  while you look at other tabs of the console, with mute and leave in the status bar. A
  browser is in one call at a time.
- Typing works the same in or out of the call.

How the audio travels: the browser encodes the microphone to Opus with WebCodecs (48 kHz,
mono, 20 ms packets) and sends packets over a WebSocket only while it detects speech, with a
little audio from just before. The runtime passes each packet to the other callers and adds
it to that person's current utterance, which ends after `VOICE_END_SILENCE_MS` without
packets. Other callers' packets are decoded and played about 80 ms behind arrival. Echo
cancellation, noise suppression and gain control are the browser's own.

Limits to know about: audio goes through the runtime over TCP, which suits a handful of
people on good connections and not a large room; speech detection is a level threshold, so a
loud room sends more than speech (the transcription filters still apply); the microphone
needs HTTPS or localhost and a browser with WebCodecs audio (current Chrome, Edge, Firefox,
Safari). It has been checked with two automated browsers, one playing recorded speech as its
microphone; it has not yet been used by people in a real call.

| Call                                | What it does                                             |
| ----------------------------------- | -------------------------------------------------------- |
| `POST /api/web/sessions` `{ name }` | Creates a session; returns `{ sessionId }`               |
| `POST /api/web/sessions/:id/end`    | Ends it                                                  |
| `POST /api/web/sessions/:id/resume` | Opens an ended web session again, same id                |
| `WS /api/web/sessions/:id/socket`   | Being in the room: typed lines up, clips down when alone |
| `WS /api/web/sessions/:id/voice`    | Being in the call: microphone packets up, audio down     |

Typing is not talking over anyone: a typed line never cuts a reply off, and its own reply
waits for the one in progress. To stop the agent there is a **Stop** button (or Escape in the
message box). Each listener sets their own volume and playback speed; neither affects the room.

The message types are in `packages/host-web/src/protocol.ts`. A session with nobody in it ends
after `WEB_SESSION_IDLE_MS` (five minutes), and so does every session when the runtime stops.
An ended web session can be opened again: it keeps its id, so the conversation continues in
the same transcript and the agent is shown its latest lines on the next turn. `VoiceOutput` is
shared between hosts: `WebHost.output` plays into the sessions it owns and passes the rest to
the output underneath (`apps/teno/src/main.ts`).

The port (`WEB_HOST_PORT`) is not published and has no login of its own. The console signs
people in, proxies it, and sets who each socket belongs to from the account.

## Discord host

Discord is on when `DISCORD_TOKEN` is set.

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
