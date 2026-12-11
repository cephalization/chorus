# The sandbox and secrets

Where the worker runs its commands, what it can reach from there, and how credentials are kept.

## The sandbox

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
  [Tailscale profile](console.md#on-your-tailnet), or publish that port the way you published the
  console and set `PREVIEW_URL` to its address.
- **Terminal.** Anyone with an account can open a terminal with the button beside the console's "Go to"
  field, which selects the terminal already open when there is one: each is a tab
  with a real shell in the sandbox, as the same user the workers run as, with sudo, starting
  in the repository of the session in view. It is drawn by
  [ghostty-web](https://github.com/coder/ghostty-web), Ghostty's terminal core compiled to
  WebAssembly. A shell keeps running while its tab is closed or the page is reloaded and
  shows its recent output again on return; it ends when its shell exits, when ended from the
  tab, or when the sandbox restarts. A terminal can read everything in the sandbox, including
  tokens placed in the workspace.
- **Changes.** The console's Changes tab asks the sandbox which files a session's checkout
  has changed (`git diff` against the commit where its branch left the default branch) and
  for each file as it was at that commit. See [Console](console.md).
- **Size.** `SANDBOX_MEMORY` (8g) and `SANDBOX_CPUS` (4) bound it.

## What the worker can reach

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

## Secrets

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
  for everyone's work, or allow all their accounts for the work in one session (in the menu
  at the top of the session, or by saying so there: see [Integrations](integrations.md)).
  Work asked for in Discord is not tied to a console account, so it gets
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
