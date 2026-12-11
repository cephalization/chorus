# Integrations

Services the workers can call besides the sandbox: an issue tracker, a calendar, a chat
workspace, any remote MCP server. They are kept in [Executor](https://executor.sh), which
runs as a service of the stack with a page and a sign-in of its own.

## What is where

- **Executor** holds the apps (a service with an API, or a remote MCP server), the accounts
  those apps sign in with, the skills an app ships, who may use each app, and a log of every
  call. All of that is added and changed on its own page, `http://localhost:4400`.
- **The runtime** holds one connection to Executor per console account, encrypted in the
  operations database next to the secrets. It makes every call; the sandbox cannot reach
  Executor and a worker never sees a connection or a credential.
- **A worker** has five more tools when the deployment has an Executor: `executor_search`,
  `executor_describe`, `executor_call`, `executor_execute` and `executor_skills`. However
  many apps are added, the list stays those five.

## Setting it up

1. Open `http://localhost:4400`. The first person to open it makes Executor's administrator
   account and its organization, so do this before publishing the port any wider.
2. Add apps and link accounts there. For GitHub: add the GitHub app, then link an account
   with a token or its OAuth sign-in.
3. In the console, open Settings, Integrations and press Connect. The browser goes to
   Executor, which asks you to sign in if you are not and shows one page naming the
   organization. Leave Approvals on Automatic and press Connect; the browser comes back to
   Settings.

Everyone else does step 3 with an Executor account of their own: with single sign-on (below)
they get one the first time they sign in, and without it an administrator invites them under
Members on Executor's page.

Reached at any address other than `http://localhost:4400`, Executor has to be told that
address: set `EXECUTOR_PUBLIC_URL` to exactly what browsers open. With the Tailscale machine
that is `https://<TS_HOSTNAME>.<your-tailnet>.ts.net:4400`.

## Signing in to Executor with a console account

Executor's accounts are its own. With single sign-on, its sign-in page has a "Continue with
SSO" button that uses the console's: someone signed in to the console goes straight through,
and someone who is not signs in at the console and is sent on. A person with no Executor
account gets one, as a member of its organization, the first time. Set three things in `.env`:

```
CONSOLE_URL=https://chorus.example.com        # the console's address, exactly; must be https
EXECUTOR_SSO_SECRET=…                          # openssl rand -hex 32
EXECUTOR_SSO_DOMAINS=example.com,example.org   # email domains of the console's accounts
```

then `docker compose up -d console executor`.

- **The address has to work from inside the stack.** Executor reads the console's
  description of itself at `CONSOLE_URL`, once, when it starts, over HTTPS with a certificate
  it trusts. A public address works. A Tailscale address works when the machine running
  Docker is on the tailnet. If the console was not answering there when Executor started,
  its log says `SSO is unavailable` and it has to be restarted.
- **Setting `CONSOLE_URL` signs everyone out of the console once**, when it was not set
  before: the console's cookies change with it.
- **An address that already has an Executor account is not taken over.** Executor's first
  administrator made a password account, and SSO with the same email is refused until that
  person signs in with the password and presses Connect SSO under Account, Security. After
  that either way works.
- **Domains gate new accounts only.** A console account whose email is at another domain
  cannot get an Executor account this way; an administrator can still invite them.
- **What the console vouches for.** Executor requires a verified email address, and the
  console says every account's is: accounts there are made by the owner or with the owner's
  invite code, and nobody is sent a message to prove an address. Whoever has the invite
  code can therefore get an Executor account, as a member, under any address at an allowed
  domain that has no account yet.
- **Password sign-in stays.** Executor has no setting to turn it off.

## Whose account a call uses

A call is made with the connection of the person who asked for the work, the same person a
secret is given for. So each person's work reaches the apps they may use in Executor, with
the accounts they linked there (or accounts an app's editor linked for everyone).

Work can use another person's connection when that person allowed it for the session:

- **Allowing it.** Each person does this for themselves, per session: "Let work others ask
  for here use my accounts" in the menu at the top of the session (the same switch is in
  the session's details), or by saying so in the
  conversation ("use my GitHub for this"), which the speaker records with `share_accounts`.
  It covers that person's Executor connection and their secrets, for work anyone asks for
  in that session, until they turn it off the same way. Nobody can turn it on for another.
- **Choosing whose.** The worker's Executor tools take `as`, a person's name. The worker
  sets it when the conversation makes clear whose accounts are meant ("open the pull
  request under Nick's account"). Left out, the call is made as the person who asked. A
  name that is neither the asker nor someone who allowed their accounts is refused, and
  the worker reports that the person needs to allow it.
- **What is recorded.** Allowing and withdrawing are events in the session's timeline, with
  how it was done. Each call that acts names the person whose connection it used.
- **What the spoken way rests on.** The runtime records it only for a person who has a line
  of their own in that conversation in the last three minutes; the speaker model decides
  that the line meant it. A line credited to the wrong person (one microphone picking up
  another person's voice) could therefore allow the wrong person's accounts. The menu item
  does not have this weakness: it is tied to the signed-in account.

- Work asked for by someone who has not connected gets no integrations: the tool answers
  that they can connect under Settings, Integrations, and the worker says so.
- Work asked for from somewhere the console did not verify an account (Discord) gets none.
- The owner sees who has connected, under Settings, Integrations.
- Disconnect there ends the connection in both places. Revoking it in Executor (Connections,
  Connected agents) does the same from the other side.

The runtime renews a connection by itself. It ends only when someone ends it, when the
person loses their membership in Executor, or when Executor's volume is replaced.

## Approvals

Nobody is at a worker to answer an approval, so connections are made with Executor's
Automatic mode: a call runs unless the app denies it. Which tools need approval, or are
never allowed, is part of an app in Executor. A connection made with another mode shows a
warning in Settings; calls through it stop and the worker reports what Executor said.

Calls that act (`executor_call`, `executor_execute`) are written into the session they were
made for, with the tool's path and whose connection was used.

## Skills

A skill is a `skills/<name>/SKILL.md` in an Executor app: instructions for using the app or
doing a kind of task with it, with reference files beside it. They are written on the app's
Skills tab. A worker lists and reads them with `executor_skills`. Skill folders with scripts
to run in the sandbox are not part of this.

## Limits

- **Two sets of accounts.** Single sign-on makes them one sign-in, but a person removed from
  the console keeps their Executor account and its password, if they set one: remove them
  under Members there too. Their connection for workers ends with their console account
  only when they or Executor end it.
- **What Executor can reach.** It is on a network with the runtime only, so an app added to
  it cannot reach the database, the sandbox or the console. It can reach the runtime's own
  ports, which have no sign-in: only people you would give the console to should be able to
  add apps.
- **A beta.** The image tag is pinned. Back up the `executor-data` volume before changing it.
- **Stopped runs.** A program that was running in Executor when it restarted is lost; the
  worker is told the call failed.
