# Architecture

How the parts fit together, where the code is, and other ways to run it.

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
| Host           | `Hooks` consumer + `VoiceOutput` (`@chorus/core`)            | `WebHost` (`@chorus/host-web`), optional `DiscordHost`                                     | Writing two layers; see [Adding a host](hosts.md#adding-a-host)       |
| Speech → text  | `SpeechToText` (`@chorus/speech`)                            | Parakeet, any OpenAI-style `/audio/transcriptions`                                         | `STT_URL`, or another layer                                   |
| Text → speech  | `TextToSpeech` (`@chorus/speech`)                            | fiato, any OpenAI-style `/audio/speech` returning Ogg Opus                                 | `TTS_URL`, or another layer                                   |
| Inbox          | `Inbox` (`@chorus/conversations`)                            | JSONL files under `CHORUS_HOME`                                                            | Another layer (sandbox filesystem, database)                  |
| Classifier     | `Classifier` over Effect's `DecisionModel` (`@chorus/agent`) | TypeSafe Jev; heuristics without a key                                                     | `CLASSIFIER_MODEL`, or any `DecisionModel` layer              |
| Agent models   | `AgentModels` (`@chorus/agent`)                              | Claude and ChatGPT subscriptions, Anthropic, OpenAI, OpenRouter, Gemini, OpenAI-compatible | The console's Settings; see [Models](models.md)                 |
| Sandbox        | `Sandbox` (`@chorus/agent`)                                  | just-bash over `CHORUS_HOME`, no network                                                   | Another layer (a container, a microVM)                        |
| Worker sandbox | `WorkerSandbox` (`@chorus/agent`)                            | The `sandbox` container: real tools and the internet                                       | `SANDBOX_URL`, or another layer (a microVM, a hosted sandbox) |
| Web            | `WebFetch` (`@chorus/agent`), the provider's web search      | Guarded page fetch; search on Anthropic, Claude and OpenAI                                 | The web search switch in Settings                             |
| Tracing        | `PhoenixTracing` (`@chorus/speech`)                          | Off; OpenInference spans over OTLP when configured                                         | `PHOENIX_COLLECTOR_ENDPOINT`                                  |
| Operations     | `Activity` (`@chorus/core`), `Ops` (`@chorus/ops`)           | Recorded to Postgres for the [console](console.md)                                           | Another `Activity` layer; or leave `OPS_DATABASE_URL` unset   |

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
docs/                    # these pages, and the original Teno analysis this rebuild started from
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
