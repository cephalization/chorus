# Console

`docker compose up` also starts the console at <http://localhost:3000> (`CONSOLE_PORT` changes
the port). It is where sessions happen, and it shows what the runtime is doing. Everything in
it updates live:

| Tab        | What it shows                                                                                  |
| ---------- | ---------------------------------------------------------------------------------------------- |
| Session    | One conversation: its transcript, work, files shown, the message box and the voice call        |
| File       | A file of the workspace under `CHORUS_HOME`: text, a diff, a page, a picture, sound or video   |
| Changes    | What a session's worker has changed: the changed files as a tree, and each one as a diff       |
| Preview    | The server a worker is showing for a session                                                   |
| Terminal   | A shell in the sandbox, for every account                                                     |
| Agent      | One agent's turns: its prompt, the model output, its tool calls, tokens                        |
| Overview   | Live sessions, headline latencies, agent status, the activity feed                             |
| Activity   | What the runtime did, newest first                                                             |
| Classifier | Every decision with its probabilities, the reply/maybe/ignore split, latency                   |
| System     | CPU, memory, event loop delay, speech and agent latencies, counters, deployment settings       |
| Settings   | Models, secrets, your account, and for the owner: accounts and the invite code                 |

Everything a person looks at is a tab that can be moved, split and closed. Tabs are opened
from the side panel's four lists (Sessions, Files, Agents, Monitor) or by name from the
"Go to" field (⌘K or Ctrl K) in the bar along the top.

Editing files and reviewing changes:

- **Files.** A text file opened from the Files list has an Edit button, except the
  conversations (the runtime's record) and files inside a repository under `/work/repos`.
  The editor is the one in [@pierre/diffs](https://diffs.com), which the console already draws
  files and diffs with. Save (the button, or ⌘S / Ctrl S) sends the write time the file was
  read at; when the file was written again since, by an agent or anyone else, nothing is
  saved and the editor shows what is on disk now beside the edits.
- **A session's checkout.** Each command a worker runs is a new shell, so the sandbox reports
  the git checkout each one ended in, and the session keeps the latest directory and branch
  (a session about a repository only counts checkouts of that repository). That is the
  directory the Changes tab reads, whether the worker is in `/work/repos/<name>` or in a
  worktree it added.
- **Changes.** The Changes button in a session's header opens every file that differs from
  where the branch left the repository's default branch, committed or not, with files git
  does not know yet. A file there can be edited in that checkout: the save is noted in the
  session's transcript and a worker at work in it is told to read the file again.
- **Comments.** Select lines of a diff by their numbers to comment on them. Comments are kept
  in the browser until "Send comments" types them into the session as one line, addressed to
  the agent, with each file and line range.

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

## Layout, and on a phone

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

## Signing in

The console shows every transcript and everything the agents say and write, so nothing in it
is served without an account, including the sync connection and the runtime's API.

- The first account made is the owner. After that an account needs the invite code, which the
  owner reads and replaces in Settings. The owner can also remove accounts.
- Every account can open every session and file, change the models and open a terminal in
  the sandbox; only the owner manages people.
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
`components/layout.tsx`; pages do not set their own margins or colours. Long transcripts are
virtualised with TanStack Virtual, and charts are Recharts through shadcn's chart component.
The console uses [`@pierre/trees`](https://trees.software/) for the file tree,
[`@pierre/diffs`](https://diffs.com/) for files and diffs, and
[`@pierre/words`](https://diffs.com/words) for streaming Markdown.

## On your tailnet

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
