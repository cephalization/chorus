# Agents

How the speaker and the workers divide the work, how sessions are opened and kept going, and
what the agents are told about development work.

Agents run when at least one [model provider](models.md) has a key. Without one the stack
transcribes and records only.

An agent's message history is never spoken; only `respond` text is. Two agents share one
workspace:

- The **speaker** is the only one with a voice. Its main tools are `respond(sessionId, text)`,
  `bash`, and `show`, which puts a file it refers to in the transcript. As the model streams
  a `respond` call, the `text` argument is piped into the `Speaker` while it is still being
  written, so the first sentence is heard before the call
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

  Work starts in two ways. The classifier starts it when a line that is being answered scores
  at or above `AGENT_RESEARCH_THRESHOLD` for needing work. The speaker starts it with
  `start_work(sessionId, request, separate?)` when its turn says no worker was started and
  the line asks for work (a short go-ahead for work that was being discussed, for example).
  With `separate`, the work gets a new session and a worker of its own, beside work already
  running: that is what a request for parallel work does. Every speaker turn states whether
  a worker started on the line, a busy worker was given it, or none was started, and the
  speaker may say work has started only when its turn or `start_work` says so.

  A worker is started whenever work is asked for while every existing one is busy. A worker
  with nothing to do for `AGENT_WORKER_IDLE_MINUTES` (default 10) is stopped, except the last
  one; its messages go with it, and the conversation's files and summary remain. There is no limit on how many run at once unless
  `AGENT_WORKERS` sets one. A worker starting a piece of work is given the notes already
  written for that conversation and the work done in it before, and the standing summary
  when it does not have the conversation in its own messages. Work has no time limit as a
  whole; one shell command has (two minutes unless the worker asks for more, ten at most). A
  worker that runs the same command three times with the same result is told to try something
  else or to hand off saying it is stuck, and when work ends with no handoff the speaker says
  that it did not finish. Claude Code and Codex compact their own conversations; on a plain
  model connection a worker is told to write down where the task stands before its messages
  are cleared. Each has its own messages and works for
  one conversation at a time; a conversation keeps its worker while that one is free. While a
  worker is at work in a conversation, every line said there is added to the result of its
  next tool call, so a correction reaches the task in progress, and the speaker's turns say
  how long the worker has been at it and what it last reported.

The workspace is the `CHORUS_HOME` directory: `/conversations/<id>.jsonl` is the inbox, `/notes`
is shared, `/files` holds the documents people add from the console, and
`/work` is where the worker clones and builds. A file added from the console is not written
into any transcript; it is still shown in the console's file viewer, and an agent that reads
it sends its contents to the model provider. Credentials do not go there: they are
[secrets](sandbox.md#secrets). The two agents reach the workspace through
different shells, because they need different things:

- The speaker's shell is [just-bash](https://github.com/vercel-labs/just-bash) in the chorus
  process. It answers in milliseconds and has no binaries and no network.
- The worker's shell is the `sandbox` container (`services/sandbox`). Each `bash` call sends
  the whole command line to a small daemon there, which runs it in a real bash, so tools like
  `grep` and `git` work on local disk. Without `SANDBOX_URL` the worker shares the speaker's
  shell.

## The main room and sessions

There is one **main room**. It is opened when the runtime starts, never ends, and is where
the console lands. Everything else is a **session**: one piece of work, with its own
transcript, voice call, workers and summary.

- **Longer work asked for in the main room gets a session; a quick lookup does not.** The
  choice is made in this order:
  1. The same pull request, issue or branch in the same repository means the session that
     already has it.
  2. Otherwise the classifier is asked two things at once: which open session the request
     continues, and whether it is long work that would take over the room (changes to code,
     research with many steps). A session it is sure the request continues (probability at
     least 0.75) gets it, whatever its size. Only sessions whose work has not ended are
     compared: a session with finished work is continued by naming what it was about.
  3. With no such session, a request below `AGENT_OWN_SESSION_THRESHOLD` (0.5) is a quick
     lookup (what is open, a version, a status, one fact): a worker does it in the main room
     and the result is said there. Each lookup is a piece of work of its own, with its own
     row, so two asked at once do not share a worker or the first asker's secrets.
  4. Anything else gets a new session.

  The guess in step 3 can be wrong, so a lookup is also counted: once its worker has run more
  than `AGENT_LOOKUP_MAX_COMMANDS` (8) shell commands it is given a session of its own while
  it runs. Its row in the main room ends by saying so, the session gets what was asked and
  the same piece of work, the worker is told to report there, and the person who asked hears
  the result in the main room, as for work that had a session from the start. A person can
  ask for the same thing ("do that in its own session"): the main room's speaker has an
  `own_session` tool that moves a lookup that is running there. Work that has finished is
  not moved.

  The main room gets a card that follows a session opened for work. Nobody is moved, and
  that worker's lines stay out of the main room. Each choice is written into the main room's
  conversation as a `routed` event, with the reason and the probabilities it rested on: the
  Activity tab shows it, and the speaker answers "why did that go there?" from it.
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

## Showing things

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

## Long sessions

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

## Development work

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
- **GitHub access.** Add a token as the secret `GH_TOKEN` (see [Secrets](sandbox.md#secrets)); the
  worker names it on the `git` and `gh` commands that need it. Without one it stops at local
  commits.
- **Other services.** A deployment with an Executor gives workers its apps and skills,
  called with the connection of whoever asked for the work, or of a person who allowed
  their accounts for the session and whom the worker named. See [Integrations](integrations.md).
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


## Trying it without a voice host

```sh
LLM_API_KEY=… TYPESAFE_API_KEY=… node packages/agent/scripts/demo.ts
```

This runs the real classifier and model against a scripted conversation, prints what the agent
says with timings, and dumps the conversation file and any notes the worker wrote.
`packages/agent/spikes/` holds the three experiments the design rests on.

## Known gaps

- When an agent's message history passes `AGENT_MAX_HISTORY` messages it is cleared, not summarized.
  The speaker's next turn is given the conversation's latest `AGENT_RECAP_LINES` lines (20).
- One worker command is capped at ten minutes. Anything that has to keep running is started
  with `bgrun` (see [The sandbox](sandbox.md)).
- Agents cannot yet leave a session. They see occupancy only as a count on each utterance.
- just-bash never settles concurrent writes through its disk-backed filesystem, so sandbox
  commands run one at a time across all agents.
