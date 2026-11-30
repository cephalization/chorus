# Models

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
