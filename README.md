# Chorus

![The Chorus console: the list of sessions grouped by what they need, the main room's transcript with a piece of work a worker finished, and the agents beside it](docs/images/console.png)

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

- **Models.** A subscription is the recommended way to run the agents: Claude with the token
  above, or ChatGPT by signing Codex in once the stack is up
  (`docker compose exec chorus codex login --device-auth`). In place of them, or beside them,
  set `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` or another provider's key. See
  [Models](docs/models.md).
- **Tailscale.** Browsers only allow a microphone over HTTPS or on localhost, so without it
  voice calls work only on the machine running the stack. Any other HTTPS proxy in front of
  the console works too. See [Signing in](docs/console.md#signing-in).
- **Discord.** Not needed. Set `DISCORD_TOKEN` to add it. See
  [Discord host](docs/hosts.md#discord-host).

Nothing needs a public port. Conversations are written to the `chorus-data` volume at
`/data/conversations/`. On boot, Chorus synthesizes a line and transcribes it back, and logs
`speech pipeline ok` when both speech services work.

## Using it

- **The main room and sessions.** The console lands in the main room, which is always open.
  Work you ask for there gets a session of its own, named by a model, with its own transcript,
  voice call and workers. The sessions list groups them as Working, Needs you and Quiet.
- **Typing and talking.** A typed line and a spoken one are handled the same way. A session
  has one voice call that anyone in it can join; say or press **Stop** to cut a reply off.
  Images can be attached to a typed line.
- **Development work.** A session can be about one GitHub repository. A worker makes changes
  on a branch, checks them with the repository's own tests, and pushes or opens a pull request
  only when the owner asked for the work to be delivered.
- **Seeing what happened.** Each piece of work is a row in the transcript with the worker's
  latest report. Files, pages and screenshots a worker shows open beside the conversation, a
  running server has a preview, and there is a terminal in the sandbox. A session's Changes
  tab shows the diff of what its worker changed, where you can comment on lines and edit files.
- **Finding things.** The "Go to" field (⌘K or Ctrl K) opens any session, file, agent or view
  by name. The console works on a phone.

## What to know before you rely on it

- **The worker has a shell and the internet.** Its sandbox container is blocked from private
  addresses and holds no credentials of its own, but a web page or a repository can still
  mislead it, and it can send what it has read to any public address.
- **Secrets are given to one command at a time.** Values are encrypted at rest, never shown
  again, and removed from command output. A command that was given a secret can still send it
  somewhere, so give a token the narrowest scope that does the work.
- **Everyone with an account sees everything.** Every session, transcript and file, and the
  model settings, and anyone can open a terminal in the sandbox. Only the owner manages
  accounts.
- **Who may ask for what is an instruction, not a mechanism.** The agents are told that pushes,
  pull requests and deletions need the owner to have asked. Nothing stops a model that
  ignores it.

[The sandbox and secrets](docs/sandbox.md) has the details and the limits.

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

Built on [Effect](https://effect.website) 4. Every swappable part (the host, speech services,
the classifier, the models, the sandbox) is an Effect layer, and the whole deployment is
composed in one file: [`apps/chorus/src/main.ts`](./apps/chorus/src/main.ts).

## More

| Page                                       | What is in it                                                               |
| ------------------------------------------ | --------------------------------------------------------------------------- |
| [Agents](docs/agents.md)                   | The speaker and the workers, sessions, long sessions, development work      |
| [Models](docs/models.md)                   | Providers, the Claude and ChatGPT subscriptions, what has been run live     |
| [The sandbox and secrets](docs/sandbox.md) | What the worker's machine has, what it can reach, how credentials are kept  |
| [Integrations](docs/integrations.md)       | Executor: apps, accounts and skills for the workers, connecting an account  |
| [Classifier](docs/classifier.md)           | How a line is judged to be for the agent, interrupting, tuning              |
| [Console](docs/console.md)                 | Its tabs, where its data comes from, phones, signing in, Tailscale          |
| [Hosts and conversations](docs/hosts.md)   | The conversation file, the web host and voice calls, Discord, adding a host |
| [Architecture](docs/architecture.md)       | Every swappable part, the repository's layout, running without Docker       |
| [Background](docs/historical-analysis.md)  | The analysis of the original Teno that this repository began with           |

Every setting is listed with its default in [`.env.example`](./.env.example).

## Working on it

```sh
vp install                 # pnpm under the hood; Node is pinned by .node-version
pnpm dev                   # node --watch, reads .env; set STT_URL / TTS_URL to reachable services
vp check && vp test        # format, lint, typecheck, then tests
```

Node 26 runs the TypeScript sources directly; there is no build step.
[Console](docs/console.md#signing-in) describes running the console against made-up traffic.
