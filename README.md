# Chorus

An agent you talk to, on your own machine, for software development. You open a session in the
browser, alone or with collaborators, and type or join its voice call. A speaker agent answers
aloud; background workers read and change code in a sandbox, run it, and show what they did.
You deploy it with Docker Compose, and it is yours: your model plan, your repositories, your
tailnet.

- **Sessions in the browser** (the console): typing, group voice calls, a repository per
  session, files and screenshots in the transcript, a preview of a server the worker is running.
- **Agents** on a Claude or ChatGPT subscription, or any of several model APIs, chosen in
  Settings.
- **A sandbox** that is a general development machine: git, gh, node, python, mise, a headless
  browser, sudo.
- **Discord voice channels** as a second place to talk to it, if you want that. Optional.

Built on [Effect](https://effect.website) 4. Every swappable part is an Effect layer, and the
whole deployment is composed in one file: [`apps/chorus/src/main.ts`](./apps/chorus/src/main.ts).

> **Status.** In use for real development sessions by its author. The host, speech and
> conversation layers come from a Discord bot that ran in production; the development workflow
> (sandbox, workers, console) is new and changing.

## Set it up

You need Docker, and for the recommended setup a Claude or ChatGPT subscription and a
Tailscale account.

```sh
cp .env.example .env
```

Fill in the first section of `.env`. The smallest setup that is worth using:

| Setting                   | What for                                                 | Where it comes from                                             |
| ------------------------- | -------------------------------------------------------- | --------------------------------------------------------------- |
| `CLAUDE_CODE_OAUTH_TOKEN` | The agents, on your Claude plan. **Recommended.**        | Run `claude setup-token` where you are signed in to Claude Code |
| `TYPESAFE_API_KEY`        | Deciding which lines are meant for the agent             | TypeSafe. Without it the agent only replies when called by name |
| `TS_AUTHKEY`              | The console on your tailnet over HTTPS. **Recommended.** | Tailscale admin console, Settings, Keys                         |
| `COMPOSE_PROFILES`        | Turns the Tailscale container on                         | Set it to `tailscale`                                           |

```sh
docker compose up --build     # the first build downloads speech models and builds the sandbox
```

Then:

1. Open the console at `https://chorus.<your-tailnet>.ts.net/` (or <http://localhost:3000> on the
   machine itself) and make the first account. That account owns the deployment.
2. In **Settings**, under **Secrets**, add a GitHub token named `GH_TOKEN` so the worker can
   read private repositories, push branches and open pull requests.
3. Create a session, give it a repository, and type or start a voice call.
4. To bring collaborators in, send them the address and the invite code from Settings.

Notes on the choices:

- **Models.** A subscription is the recommended way to run both agents: Claude with the
  token above, or ChatGPT by signing Codex in once the stack is up
  (`docker compose exec chorus codex login --device-auth`). In place of them, or beside them,
  set `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` or another provider's key; see [Models](#models).
- **Tailscale.** Browsers only allow a microphone over HTTPS or on localhost, so without it
  voice calls work only on the machine running the stack. Any other HTTPS proxy in front of
  the console works too; see [Signing in](#signing-in) and [On your tailnet](#on-your-tailnet).
- **Discord.** Not needed. Set `DISCORD_TOKEN` to add it; see [Discord host](#discord-host).

Nothing needs a public port. Conversations are written to the `chorus-data` volume at
`/data/conversations/`. On boot, chorus synthesizes a line and transcribes it back, and logs
`speech pipeline ok` when both speech services work.

## How it fits together

```text
  host (browser, Discord, yours)       conversations                      agents
 ┌──────────────────────────┐   ┌───────────────────────────┐   ┌───────────────────────────┐
 │ per-speaker Opus packets ├──►│ Listener: Ogg → STT       ├──►│ classifier: reply? done?  │
 │ joins, leaves, lifecycle │   │   → Inbox (JSONL per      │   │   interruption? research? │
 │                          │   │     conversation)         │   │        │ start a turn     │
 │                          │   │                           │   │ speaker ◄── notes ── worker
 │ VoiceOutput.play / stop  │◄──┤ Speaker: text → sentences │◄──┤ respond(sessionId, text)  │
 └──────────────────────────┘   │   → TTS → floor check     │   │ bash over a shared sandbox│
                                └───────────────────────────┘   └───────────────────────────┘
```

| Seam           | Service (package)                                            | Ships with                                                                                 | Swap by                                                       |
| -------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| Host           | `Hooks` consumer + `VoiceOutput` (`@chorus/core`)            | `WebHost` (`@chorus/host-web`), optional `DiscordHost`                                     | Writing two layers; see [Adding a host](#adding-a-host)       |
| Speech → text  | `SpeechToText` (`@chorus/speech`)                            | Parakeet, any OpenAI-style `/audio/transcriptions`                                         | `STT_URL`, or another layer                                   |
| Text → speech  | `TextToSpeech` (`@chorus/speech`)                            | fiato, any OpenAI-style `/audio/speech` returning Ogg Opus                                 | `TTS_URL`, or another layer                                   |
| Inbox          | `Inbox` (`@chorus/conversations`)                            | JSONL files under `CHORUS_HOME`                                                            | Another layer (sandbox filesystem, database)                  |
| Classifier     | `Classifier` over Effect's `DecisionModel` (`@chorus/agent`) | TypeSafe Jev; heuristics without a key                                                     | `CLASSIFIER_MODEL`, or any `DecisionModel` layer              |
| Agent models   | `AgentModels` (`@chorus/agent`)                              | Claude and ChatGPT subscriptions, Anthropic, OpenAI, OpenRouter, Gemini, OpenAI-compatible | The console's Settings; see [Models](#models)                 |
| Sandbox        | `Sandbox` (`@chorus/agent`)                                  | just-bash over `CHORUS_HOME`, no network                                                   | Another layer (a container, a microVM)                        |
| Worker sandbox | `WorkerSandbox` (`@chorus/agent`)                            | The `sandbox` container: real tools and the internet                                       | `SANDBOX_URL`, or another layer (a microVM, a hosted sandbox) |
| Web            | `WebFetch` (`@chorus/agent`), the provider's web search      | Guarded page fetch; search on Anthropic, Claude and OpenAI                                 | The web search switch in Settings                             |
| Tracing        | `PhoenixTracing` (`@chorus/speech`)                          | Off; OpenInference spans over OTLP when configured                                         | `PHOENIX_COLLECTOR_ENDPOINT`                                  |
| Operations     | `Activity` (`@chorus/core`), `Ops` (`@chorus/ops`)           | Recorded to Postgres for the [console](#console)                                           | Another `Activity` layer; or leave `OPS_DATABASE_URL` unset   |

## Layout

```text
apps/chorus/               # the deployment: one Layer graph, composed in src/main.ts
apps/console/            # the console (React, Tailwind, shadcn/ui) and its sign-in server, its own container
packages/core/           # host-agnostic contracts: SessionRef, Hooks, VoiceOutput, model choice
packages/speech/         # SpeechToText, TextToSpeech, Ogg Opus muxer, boot self-check, tracing
packages/conversations/  # Listener (speech in), Speaker (speech out), Inbox, Floor (who is talking)
packages/agent/          # the classifier, sandbox, the speaker and worker agents, and what starts their turns
packages/host-discord/   # Discord: gateway, slash commands, voice sessions, consent, autojoin
packages/host-web/       # the browser as a host: sessions with typing and voice calls, from the console
packages/ops/            # operations: records what the runtime does to Postgres, serves the files
services/tts/            # fiato TTS (Python, ONNX) behind /v1/audio/speech
services/sandbox/        # the worker's sandbox: a development machine behind POST /exec
services/tailscale/      # what the optional Tailscale container serves
docker-compose.yml       # chorus, sandbox, stt, tts; console, postgres, zero (+ tailscale and phoenix profiles)
docker-compose.dev.yml   # postgres and zero alone, for working on the console
docs/historical-analysis.md  # the original Teno analysis this rebuild started from
```

## Running it other ways

### Without Docker

```sh
vp install                 # pnpm under the hood; Node is pinned by .node-version
pnpm dev                   # node --watch, reads .env; set STT_URL / TTS_URL to reachable services
vp check && vp test        # format, lint, typecheck, then tests
```

Node 26 runs the TypeScript sources directly; there is no build step.

### Other platforms

The compose file is the reference topology: one long-running `chorus` container, two stateless
speech services on a private network, and one volume. On a platform such as Railway, deploy
`Dockerfile` and `services/tts/Dockerfile` as separate services and set `STT_URL` and `TTS_URL`
to their private addresses. Run exactly one `chorus` replica, with no sleep and no scale-to-zero.

A green build does not prove voice works. The release check is a live voice call in a session
on the deployed service.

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

- The **speaker** is the only one with a voice. Its tools are `respond(sessionId, text)`,
  `bash`, and `show`, which puts a file it refers to in the transcript. As the model streams a `respond` call, the `text` argument is piped into the
  `Speaker` while it is still being written, so the first sentence is heard before the call
  is complete. The tool result tells the model what was actually said.
- The **worker** never speaks. It does work that would stall the room, writes the result
  under `/notes`, and hands a summary to the speaker, which is queued behind whatever the
  speaker is doing. Its tools:

  | Tool                          | What it does                                               |
  | ----------------------------- | ---------------------------------------------------------- |
  | web search                    | The provider's own, when it has one and the switch is on   |
  | `web_fetch(url)`              | A public page as Markdown                                  |
  | `bash(command, timeout?)`     | A real shell in the sandbox container, with sudo           |
  | `progress(sessionId, text)`   | A one-sentence report on long work; the task goes on       |
  | `show(sessionId, paths)`      | Puts files in the transcript: images drawn in place        |
  | `view_image(path)`            | Lets the model look at an image (Claude subscription only) |
  | `handoff(sessionId, summary)` | Tells the speaker the work is ready                        |

  One worker is started with the runtime and kept. Another is started whenever work is asked
  for while every existing one is busy, and a worker with nothing to do for
  `AGENT_WORKER_IDLE_MINUTES` (default 10) is stopped; its messages go with it, and the
  conversation's files and summary remain. There is no limit on how many run at once unless
  `AGENT_WORKERS` sets one. A worker starting a piece of work is given the notes already
  written for that conversation and the work done in it before, and the standing summary
  when it does not have the conversation in its own messages. Work has no time limit as a
  whole; one shell command has (two minutes unless the worker asks for more, ten at most). A
  worker that runs the same command three times with the same result is told to try something
  else or to hand off saying it is stuck, and when work ends with no handoff the speaker says
  that it did not finish. Claude Code and Codex compact their own conversations; on a plain
  model connection a worker is told to write down where the task stands before its messages
  are cleared.
  Each has its own messages and works for
  one conversation at a time; a conversation keeps its worker while that one is free. While a
  worker is at work in a conversation, every line said there is added to the result of its
  next tool call, so a correction reaches the task in progress, and the speaker's turns say
  how long the worker has been at it and what it last reported.

The workspace is the `CHORUS_HOME` directory: `/conversations/<id>.jsonl` is the inbox, `/notes`
is shared, `/files` holds the documents people add from the console, and
`/work` is where the worker clones and builds. A file added from the console is not written
into any transcript; it is still shown in the console's file viewer, and an agent that reads
it sends its contents to the model provider. Credentials do not go there: they are
[secrets](#secrets). The two agents reach the workspace through
different shells, because they need different things:

- The speaker's shell is [just-bash](https://github.com/vercel-labs/just-bash) in the chorus
  process. It answers in milliseconds and has no binaries and no network.
- The worker's shell is the `sandbox` container (`services/sandbox`). Each `bash` call sends
  the whole command line to a small daemon there, which runs it in a real bash, so tools like
  `grep` and `git` work on local disk. Without `SANDBOX_URL` the worker shares the speaker's
  shell.

### The main room and sessions

There is one **main room**. It is opened when the runtime starts, never ends, and is where
the console lands. Everything else is a **session**: one piece of work, with its own
transcript, voice call, workers and summary.

- **Work asked for in the main room gets a session.** The same pull request, issue or branch
  in the same repository means the session that already has it; otherwise the classifier
  compares the request with each open session and picks one only when it is sure
  (probability at least 0.75), and a new session is opened when it is not. The main room
  gets a card that follows the session. Nobody is moved, and the worker's lines stay out of
  the main room.
- **A session the agent opens is named by a model.** The page writer's model writes a title of
  a few words from the request. Opening waits for it up to `AGENT_TITLE_WAIT_MS` (3000); a
  title that takes longer replaces the first one, which is the request itself cut short. A
  title is a `session_titled` event in the session's conversation, and the latest one is its
  name. `AGENT_SESSION_TITLES=false` turns this off.
- **Voice stays connected and moves.** Joining voice opens the microphone once. Opening
  another session only shows it; **Talk here** on a session moves your voice there without
  a new prompt, and the bar along the top always says where your voice is. A person counts as being
  in a session when their voice is there, or when they have it open and their voice is
  nowhere else, so the agent does not speak to someone who is only reading.
- **Updates are spoken only where they belong.** A worker's progress and result are said in
  the session the work belongs to, to the people there. Everywhere else the session's card
  changes and the session is marked in the list. One exception: when work asked for in the
  main room finishes and the person who asked is still there and did not hear it in the
  session, the main room's speaker tells them the result, after waiting for a gap, unless
  the talk has moved on. Otherwise the main room's speaker says where work stands when asked.
- **Work is a row in the transcript.** Each piece of work shows what was asked and by whom,
  the worker's latest report, the time taken and the tokens used, changing in place, and
  stays as the record. A line given to a busy worker is counted on that row.
- **A move is offered when the talk changes subject.** In a session with a subject, each line
  is checked against it. After `AGENT_DRIFT_LINES` (8) lines and `AGENT_DRIFT_MS` (two
  minutes) off the subject, with no line on it in between, the session shows an offer to
  move to the session the talk belongs to, or to a new one. It is never spoken. The first
  person to accept takes the off-topic lines along; the others are then offered the same
  move. Off-topic lines are not given to the session's worker.
- **Lines can be moved afterwards.** Choose lines in a session and move them to another one,
  or tell the agent that they were about other work. They keep the times they were said, and
  a marker stays where they were. The owner can move any line; other people only their own.
- **Sessions archive themselves.** A session stops being listed as open when its pull request
  was merged or closed, when its work finished and nobody has spoken in it for
  `AGENT_ARCHIVE_FINISHED_HOURS` (24), or when nothing has happened in it for
  `AGENT_ARCHIVE_IDLE_DAYS` (7). Archived sessions stay readable and open again when someone
  talks or types in them. Anyone signed in can archive one by hand, from its row in the
  sessions list or its header; archived sessions are listed at the bottom of that panel,
  closed until opened. Nothing is deleted.

### Showing things

- **Asked for means opened.** When a person asks to see something, it opens beside the
  conversation for that person: a file (`show` with `open`), the preview or another session
  (`open_view`). Files shown as part of work stay as cards.
- **Sessions as cards.** When the speaker talks about another session, it puts a card for that
  session in the transcript (`show_session`): its name and where its work stands, opening the
  session when pressed.
- **Generated pages.** The speaker and the workers can have a page made (`page`): they pass
  the facts and a description, and a third agent, the page writer, answers with one HTML page.
  It has no tools, and its model is chosen in Settings (the speaker's unless another is
  chosen; `PAGES_MODEL` before anyone has). The page is a file under
  `/notes/<session>-pages/`, shown like any file, and calling `page` again with the same name
  changes it. Every page links one style sheet (`packages/core/src/page-style.ts`) that the
  console puts in place and that follows the console's theme.
- **Where pages run.** The console draws a page in a frame without the console's origin: its
  scripts run, but it cannot read the console's cookies or storage or call its API as the
  person signed in. A page may load from and send to public addresses, so a page built from
  untrusted content could send out what it displays.
- **The activity tab** reads a turn as steps in the agent's own words, with its commands
  under each step; a switch shows the raw log.

### Long sessions

Sessions are expected to run for hours, and sometimes days. The transcript is never cut, but
no agent keeps all of it in its messages, so three things carry a long session:

- **A standing summary.** After every `AGENT_SUMMARY_EVERY` (60) spoken lines, and when a
  session ends, a worker with nothing else to do rewrites `/notes/<session>.summary.md`:
  what the session is for, what was decided, what was done, what is open, and what would be
  costly to forget. It is a rewrite each time, not a log, and it is a file like any other
  note: open it from Files, or correct it by hand.
- **A recap when messages are lost.** A speaker whose messages were cleared or compacted
  away, or that takes up a conversation it did not have, starts its next turn with that
  summary and the conversation's latest `AGENT_RECAP_LINES` (20) lines. Workers are told to
  read the summary before the transcript.
- **A speaker per live session.** Up to `AGENT_SPEAKERS` (3) speakers each keep the messages
  of one live conversation, so two rooms do not share a memory and can be answered at once.
  A session that ends frees its speaker, which keeps its messages until another session
  needs it; with more live sessions than speakers, the extra ones share.

The console's session tab loads the latest 1,500 lines and has a control to load earlier
ones. What is not covered: the summary is only as good as the model writing it, it can be
up to 60 lines behind, and nothing checks it against the transcript.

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
  never committed to the default branch or merged. It rewrites pushed commits or force-pushes
  only when the owner asked for exactly that, never on the default branch, and with
  `--force-with-lease`. The worker pushes and opens
  a pull request only when the owner asked for the work to be delivered.
- **GitHub access.** Add a token as the secret `GH_TOKEN` (see [Secrets](#secrets)); the
  worker names it on the `git` and `gh` commands that need it. Without one it stops at local
  commits.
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
- **Seeing things.** Files an agent shows appear in the transcript: images drawn in place
  and opening large when clicked, sound and video playing in place, everything else as a
  card that opens the file in a tab beside the session. A worker's note is shown when it
  hands off. The file viewer shows pictures and plays sound and video too. On the Claude subscription the worker can look at an
  image itself, so it can check a screenshot before describing it.
- **Notes.** A task's result is `/notes/<conversation>.md`; long work keeps
  `/notes/<conversation>.progress.md`; decisions that matter in later sessions go in
  `/notes/repos/<owner>-<name>.md`, which the worker reads before working in that repository.

### The sandbox

`services/sandbox` is a general development machine (Debian): git, gh, node, pnpm, yarn,
python, uv, [mise](https://mise.jdx.dev) for any other language or version a project pins,
build tools and headers, database clients, and the system libraries and fonts a headless
Chromium needs.

- **What lasts.** The home directory, package caches, mise's installs and Playwright's
  browsers are on the workspace volume, so they outlive the container. System packages
  installed with `apt-get` do not; names listed in `/data/.home/apt-packages.txt` are
  installed again at each start, and the worker is told to add what a project needs there.
- **Processes.** A command ends with everything it started. `bgrun start <name> <command>`
  keeps a process running (a dev server, a database); `bgrun logs`, `bgrun list` and
  `bgrun stop` read and end it. They stop when the container restarts.
- **Preview.** The worker's `preview` tool shows a server it is running to the people in a
  session: a Preview button appears in that session's header. Each session has its own
  preview, and they share one address: the console serves them on a second port
  (`PREVIEW_PORT`, 3001), behind the same sign-in, and opening a session's preview records in
  a cookie which one this browser is looking at. So one browser looks at one preview at a
  time. The previewed server is code a worker started, so it is not given the console's
  cookies, and the console refuses requests that change something when they come from
  another origin. To reach it from another device, use the
  [Tailscale profile](#on-your-tailnet), or publish that port the way you published the
  console and set `PREVIEW_URL` to its address.
- **Terminal.** The owner can open a terminal with the button beside the console's "Go to"
  field, which selects the terminal already open when there is one: each is a tab
  with a real shell in the sandbox, as the same user the workers run as, with sudo, starting
  in the repository of the session in view. It is drawn by
  [ghostty-web](https://github.com/coder/ghostty-web), Ghostty's terminal core compiled to
  WebAssembly. A shell keeps running while its tab is closed or the page is reloaded and
  shows its recent output again on return; it ends when its shell exits, when ended from the
  tab, or when the sandbox restarts. Other accounts cannot open one.
- **Size.** `SANDBOX_MEMORY` (8g) and `SANDBOX_CPUS` (4) bound it.

### What the worker can reach

Web pages and repositories are untrusted text handed to an agent with a shell, so the worker
is fenced in rather than trusted:

- The sandbox container gets no `.env` and holds no secrets of its own: a command gets the
  [secrets](#secrets) it named, in its environment, and nothing else. Commands run as the
  `agent` user, which has sudo: inside the container the worker can install and change anything.
- At start the container blocks every private address (the other containers, the Docker host,
  your LAN, cloud metadata endpoints) and refuses to start if it cannot. The public internet
  is open. This needs the `NET_ADMIN` capability for that one step; it is then removed from
  everything the worker runs, root included, so the rules cannot be changed from inside.
- `web_fetch` runs in the chorus process, so it refuses any address that is not public. The
  check happens when the connection is made, after DNS and on every redirect.
- Only the speaker can talk, and it sees the worker's result as a note, not as instructions.

What this does not prevent: a page can still mislead the worker, and the worker can send what
it has read (transcripts and notes are in its workspace) to any public address. The sandbox's
exec endpoint has no authentication; compose does not publish it.

### Secrets

Credentials for the workers' commands (a GitHub token, an API key) are added in **Settings**,
under **Secrets**, each with a name that is the environment variable a command gets it as.

- **Where a value is kept.** Encrypted (AES-256-GCM) in the operations database, in a schema
  the sync server does not follow. The key is `SECRETS_KEY`, or a file the runtime makes on
  its own volume (`/secrets/secrets.key`), which the sandbox does not have. Lose the key and
  the stored values cannot be read: add them again.
- **Who can read a value.** Nobody, after it is saved. The console lists names, owners and
  when each was last used, and can replace or delete a secret.
- **How a command gets one.** The worker's `bash` tool takes a list of secret names. The
  values are put in the environment of that one command. The model sees names only.
- **Who may use one.** A secret belongs to the person who added it. By default it is given
  only to work that person asked for while signed in to the console; its owner can allow it
  for everyone's work. Work asked for in Discord is not tied to a console account, so it gets
  only secrets allowed for everyone. A command that names a secret it may not have is not run.
- **What is removed.** The value, its URL-encoded form and its base64 forms are replaced with
  `[secret NAME]` in every command's output (the speaker's shell included), in notes handed
  to an agent, and in files opened in the console. So a command that prints a secret, or one
  that reads a file an earlier command wrote it into, does not put it in front of a model.
- **A record.** Each command that was given a secret is an event in the session's timeline:
  which secrets, which worker.
- **Files.** A file added under `/files` that looks like a credential (`.env`, a key file, a
  known token format) is held back with an offer to add a secret. Files already there are
  listed for the owner in Settings, where the `NAME=value` lines of one can be moved into the
  store and the file deleted.

What this does not prevent. While a command runs, the value is in the sandbox: the command, or
anything it starts, can write it to a file, send it to any public address, or print it in a
form the scrubbing does not know (reversed, split, encrypted). A file holding it can be
downloaded from the console as raw bytes. A page that misleads the worker into naming a secret
on a command it chose is the attack this leaves open. Closing it needs the credential to stay
out of the sandbox: an outbound proxy that attaches it to requests, which is planned
([#27](https://github.com/cephalization/chorus/issues/27)). Until then, give a token the
narrowest scope that does the work.

### Models

Each agent runs on a provider and model chosen in the console's Settings tab, and the choice
can be changed while the runtime is up. A provider can be chosen when its key is in the
runtime's environment; keys are never entered, stored or shown in the console.

| Provider             | Environment                          | Models offered                   | Web search |
| -------------------- | ------------------------------------ | -------------------------------- | ---------- |
| Anthropic API        | `ANTHROPIC_API_KEY`                  | The Claude 5 family              | Yes        |
| Claude subscription  | `CLAUDE_CODE_OAUTH_TOKEN`            | The Claude 5 family              | Yes        |
| ChatGPT subscription | A Codex sign-in (`codex login`)      | The GPT-6 models Codex offers    | Yes        |
| OpenAI API           | `OPENAI_API_KEY`                     | The `gpt-6` models the key lists | Yes        |
| OpenRouter           | `OPENROUTER_API_KEY`                 | Any id, typed in                 | No         |
| Google Gemini        | `GOOGLE_API_KEY` or `GEMINI_API_KEY` | The Gemini 4 models              | No         |
| OpenAI-compatible    | `LLM_API_KEY`, `LLM_BASE_URL`        | What the endpoint lists          | No         |

- Any model id can be typed in when it is not in the list.
- Web search is on by default where the provider has one, for both agents, and has a switch
  per agent. The provider runs the search; results come back to the model as untrusted text.
  The speaker is told to use it only for a fact one search answers.
- A change applies from each agent's next turn. The agent then starts its messages over on the
  new model, with a recap of the conversation's latest lines.
- The choice is kept in `CHORUS_HOME/settings/models.json`. `SPEAKER_MODEL` and `WORKER_MODEL`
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

**ChatGPT subscription.** OpenAI's supported way to use a ChatGPT plan from a program is
Codex, driven through the Codex SDK. That is what this provider does: each turn runs in the
`codex` CLI, with the agent's own system prompt in place of Codex's, the agent's own tools
served to it over MCP from the runtime, Codex's built-in tools (shell, file edits, browser,
images, plugins) switched off, a read-only sandbox, and an empty working directory. Codex
keeps the sign-in in `auth.json` under `CODEX_HOME` and refreshes it; in compose that is the
`chorus-secrets` volume, which the sandbox does not have. Sign in one of three ways:

- `docker compose exec chorus codex login --device-auth`, then follow the code it prints. Device
  code sign-in has to be allowed in your ChatGPT security settings.
- Run `codex login` on a machine with a browser and copy the file in:
  `docker compose cp ~/.codex/auth.json chorus:/secrets/codex/auth.json`.
- Set `CODEX_AUTH_JSON` to that file's contents; it is written once, if no sign-in is there.

The provider can be chosen in Settings as soon as the file exists; no restart is needed.
Three things differ from the Claude subscription. Codex does not stream what a tool call is
going to say, so the speaker's first word comes when its `respond` call is complete, not while
it is being written. Every agent uses the same sign-in file; OpenAI's guidance is one file per
stream of work, and two processes refreshing at the same moment may sign each other out.
And OpenAI describes API keys as the default for automation, with ChatGPT sign-in for
trusted, private use; a personal deployment is that, a product offered to others is not.
`node packages/agent/scripts/codex-check.ts` runs turns on this machine's own Codex sign-in
and prints what comes back, including which tools the model says it has.

Checked live so far: the Claude subscription provider (turns, streamed speech, web search) and
the OpenAI-compatible provider. The Anthropic API, OpenAI, OpenRouter and Gemini providers are
type-checked and share the tested agent loop, but have not been run against their services.
The ChatGPT subscription provider has been run up to the sign-in, with its configuration
accepted by the `codex` CLI; no turn has been run on a signed-in plan yet.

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
| Files      | The workspace under `CHORUS_HOME`: a file tree, a viewer, adding and deleting files               |
| System     | CPU, memory, event loop delay, speech and agent latencies, counters, deployment settings          |
| Settings   | Which model each agent runs on, secrets, your name, and for the owner: accounts and the invite    |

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

### On a phone

The console lays itself out by the width of the window:

| Window         | Layout                                                                     |
| -------------- | -------------------------------------------------------------------------- |
| 1100 px and up | A bar along the top, a side panel, and tabs that can be split and arranged |
| 820 to 1099 px | The bar along the top and a side panel beside one set of tabs              |
| under 820 px   | The bar along the top, one set of tabs, and the side panel as a sheet      |

The bar along the top has a "Go to" field (⌘K or Ctrl K) that finds sessions, files, agents
and views by name, with buttons beside it for a new session, the terminal, and the preview
of the session in view while a worker is showing a server. It also shows the voice call this
browser is in and whether the data is current. The side panel has four lists as tabs:
Sessions, Files, Agents and Monitor. In a narrow window the first button of the bar opens the
side panel over the tabs, the bar leaves out the console's name, and the theme and the tab
layout are in the account menu.

The sessions list is in three groups. **Working**: a worker is on a piece of work in the
session. **Needs you**: its work finished or failed, or a reply came, and this browser has
not shown the session since. **Quiet**: the rest. What a browser has shown is kept in that
browser, so opening a session moves it to Quiet there and nowhere else.

It is checked against a folding iPhone in Safari, using the sizes Safari gives a page as
measured in the simulator: 382 × 580 closed, 669 × 825 open in portrait, 951 × 543 open in
landscape, and 678 × 340 closed and turned. Below the wide layout a new browser starts with
only the main room open, and the tab strip scrolls sideways. On a phone-width or short window
the message box is one row, headers are tighter, and under 420 px of height the bar along
the top is shorter.

For touch: fields are 16 px so that Safari does not zoom into them, controls that otherwise
appear on hover are always shown, and the buttons of the bar along the top take a finger's
width of touch however small they are drawn. The console is as tall as what is visible, so the message box sits above the on-screen
keyboard; it keeps its content inside the screen's safe areas; and the screen is kept on
while your voice is in a call. Added to the home screen, it opens without the browser's bars.

The first load is the session view only. Charts, the file viewer, the terminal, settings and
the monitoring tabs load the first time one is opened.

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
of it: browsers only give a page the microphone over HTTPS or on localhost. The
[Tailscale profile](#on-your-tailnet) does this with two lines in `.env`; a reverse proxy or
another tunnel works as well. Set `CONSOLE_URL` to that address if there is only
one. To share an address with other things, set `CONSOLE_BASE` to a path such as `/chorus` and
route that path to the console; the proxy may pass the path through or cut it off. The database password defaults to `chorus` (`OPS_DB_PASSWORD`), which is only acceptable
because nothing outside the compose network can reach it.

To work on the console without a voice host or any keys, run it against a made-up room:

```sh
docker compose -f docker-compose.dev.yml up -d   # postgres and zero on their own
node packages/ops/scripts/simulate.ts            # fake traffic into the database; files on :8090
vp run @chorus/console#dev                         # the console on http://localhost:3100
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

### On your tailnet

The console is published on this machine only. The `tailscale` compose profile puts it on your
tailnet as a machine of its own, over HTTPS, which is also what browsers require before they
allow a microphone:

```
COMPOSE_PROFILES=tailscale
TS_AUTHKEY=tskey-auth-…        # Tailscale admin console > Settings > Keys
TS_HOSTNAME=chorus               # optional
```

After `docker compose up -d` the console is at `https://chorus.<your-tailnet>.ts.net/` and the
preview at port 3001 of the same name. The key is used at the first start; the login is kept
in the `tailscale-state` volume. The tailnet needs HTTPS certificates enabled. The container
forwards the two ports listed in `services/tailscale/serve.json` to the console; only people on your tailnet can reach them, and the console's
sign-in still applies.

## Web host

`WebHost` makes the browser a host next to Discord. It holds the main room, and in the
console **New session** creates another. A session that ended because everyone left it is
opened again by whoever next connects to it. Opening a session is having its room open: you can type straight away, and what you type is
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
  while you look at other tabs of the console, with mute and leave in the bar along the top. A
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

**One session is heard at a time.** With several sessions on screen, replies are played for the
one whose pane was used last; in a voice call, only the call is heard. A reply to another
session on screen is shown and not played, and its pane says so. Two browser windows on the
console are not coordinated: each plays its own.

**Images go with a typed line.** Attach them with the button in the message box, paste one, or
drop them on the conversation: PNG, JPEG, GIF and WebP, at most six a line. Each is made
smaller in the browser when it is over 3.5 MB or 2400 pixels on its longest side, uploaded to
`/files/<session>/`, and named in the line's `attachments`. The transcript draws them under
the line, and the worker that takes the request is given their paths. A worker can look at
them with `view_image` on the Claude subscription and ChatGPT connections; on a plain model
connection it is told that it cannot.

Every room socket (not the voice call's) is also sent each line of its transcript as a `line`
message (what people said or typed, and what the agent said aloud), for clients that do not
follow the console's sync, such as a native app. The console shows the transcript from the sync
and ignores them.

The message types are in `packages/host-web/src/protocol.ts`. A session with nobody in it ends
after `WEB_SESSION_IDLE_MS` (five minutes), and so does every session when the runtime stops.
An ended web session can be opened again: it keeps its id, so the conversation continues in
the same transcript and the agent is shown its latest lines on the next turn. `VoiceOutput` is
shared between hosts: `WebHost.output` plays into the sessions it owns and passes the rest to
the output underneath (`apps/chorus/src/main.ts`).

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
  ended unexpectedly. Autojoin preferences persist in `CHORUS_HOME/hosts/discord/autojoin.json`.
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
