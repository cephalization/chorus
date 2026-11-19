# Teno Reborn

Historical analysis and ground-up architecture for a greater Discord meeting assistant.

> First-commit analysis for the new `teno-reborn` repository, written to stand alone as its root README.
> This is a proposal, not an implementation, migration, benchmark report, or claim of production readiness.
> The initial repository contains analysis only: all application layouts and delivery gates below are proposed.

## Contents

1. [Executive recommendation](#1-executive-recommendation)
2. [Scope, provenance, and confidence](#2-scope-provenance-and-confidence)
3. [What historical Teno actually does](#3-what-historical-teno-actually-does)
4. [Preserve the concepts; retire the mechanisms](#4-preserve-the-concepts-retire-the-mechanisms)
   - [Licensing and source provenance](#licensing-and-source-provenance)
5. [Source-level defects and trust failures](#5-source-level-defects-and-trust-failures)
6. [Discord transport is a release-blocking foundation](#6-discord-transport-is-a-release-blocking-foundation)
7. [Proposed monorepo and runtime shape](#7-proposed-monorepo-and-runtime-shape)
8. [Models, speech providers, and routing](#8-models-speech-providers-and-routing)
9. [Native tools and authorization](#9-native-tools-and-authorization)
10. [Identity, ACL, consent, and retention](#10-identity-acl-consent-and-retention)
11. [Observability, evaluation, latency, and cost](#11-observability-evaluation-latency-and-cost)
12. [Delivery phases with measurable exit gates](#12-delivery-phases-with-measurable-exit-gates)
13. [Risks and decisions that remain open](#13-risks-and-decisions-that-remain-open)
14. [Evidence index and final decision](#14-evidence-index-and-final-decision)

## 1. Executive recommendation

Build a **consent-first Discord meeting assistant with durable, attributable memory**, not a port of the old bot.
Its distinguishing experience should be a useful participant that knows when to remain silent, can answer with evidence,
can move between voice and text, and can execute narrowly authorized tasks without turning a transcript into authority.

Build both historical services afresh in one **TypeScript modular-monolith monorepo**, with an isolated long-lived
Discord/voice process and shared domain, policy, AI, and persistence modules. Run web/API and durable jobs as
separate entrypoints of the same application, not as independently designed microservices.
Use Postgres as the authoritative store, optional object storage for explicitly retained audio and exports,
and Postgres-backed jobs plus an outbox for recovery. Redis is optional caching, not the only copy of a meeting.
Keep the media boundary replaceable so a Go transport can be introduced if measured reliability or scale warrants it.

Use a **streaming STT → configurable reasoning model → streaming TTS** pipeline as the first inspectable baseline.
Benchmark native realtime speech and **GPT-Live + Responses backend reasoning** in parallel after the transport
and privacy gates pass; full-duplex voice need not imply moving tools or durable memory into the speech model.
Do not make the first release depend on an opaque speech-to-speech session being the canonical meeting record.
Prefer **Responses API native tools** for the new text reasoning/tool runtime, with `gpt-6.1-sol` as a concrete
current frontier benchmark candidate and `gpt-realtime-2.1` for the realtime speech comparison. This is a modern
ground-up design, not a conservative migration of Chat Completions or the old Go relay boundary.
Use frontier reasoning for difficult synthesis and tool planning; route routine work to cheaper models only after evaluation.

### What a greater Teno gives participants

- **Live notes with evidence:** read speaker-attributed notes as the meeting unfolds, correct uncertain names, and
  open a decision or recap claim at its supporting transcript segments rather than trusting an unsupported summary.
- **Action items with human control:** see proposed owners, dates and source quotes; approve a draft task or channel
  message before it becomes an external action. Uncertain assignments remain proposals, not invented commitments.
- **Private meeting memory:** ask “What did we decide last week?” across only meetings the requester can access,
  inspect citations, and explicitly choose whether an answer stays private or is shared to an authorized channel.
- **Multilingual participation:** evaluate language-aware transcription, jargon/name hints and optional translated
  notes, retaining original-language evidence and uncertainty; do not promise untested language coverage.
- **Quiet, natural voice help:** ask concise follow-ups without leaving the call, interrupt unwanted speech, and
  combine voice with text while keeping listening/recording status, consent, retention and deletion understandable.

These are proposed user capabilities and acceptance scenarios, not implemented features or proven model abilities.
The first engineering investment is not a prettier dashboard or a longer prompt. It is proving:

1. Current Discord encrypted voice can be received and sent reliably, including DAVE transitions.
2. No participant audio reaches a provider before the applicable consent policy permits it.
3. Final transcript events survive process failure, reconnects, and repeated deliveries.
4. Every read, export, model context construction, and tool action enforces the same meeting ACL.
5. Latency, quality, and cost can be measured on a representative, legally collected evaluation set.

**Do not upgrade the historical applications in place.** Preserve the repositories as evidence and product references.
Reimplement their strongest concepts with explicit state machines, typed events, contemporary transports, and tests.
**Adoption gate for all stack, model, packaging and architecture recommendations: validate in a live multi-peer deployment; docs and structural checks are not proof.**

## 2. Scope, provenance, and confidence

### Historical snapshots

All references prefixed `T:` refer to historical **teno**, inspected at:

- Commit `7f829cb47e40ca03a84bb6e8d55fcefc152db363` (`7f829cb`), dated 2023-09-08, “Update README.md”.
- Repository: [deablabs/teno](https://github.com/deablabs/teno/tree/7f829cb47e40ca03a84bb6e8d55fcefc152db363); paths below are repository-relative.
- This is a Yarn Classic/Turbo workspace, Node 18, with TypeScript bot and Remix dashboard.

All references prefixed `V:` refer to historical **teno-voice**, inspected read-only at:

- Repository: [deablabs/teno-voice](https://github.com/deablabs/teno-voice/tree/7288dfb2ed6d4c46bec2be48fe8437bf1c31745f).
- Commit `7288dfb2ed6d4c46bec2be48fe8437bf1c31745f` (`7288dfb`), dated 2024-03-15, “Update deploy script”.
- Go module targets Go 1.20 and pins disgo `v0.16.7`.

These hashes identify the exact code examined, not when each feature was introduced.
The two checkout heads are not evidence that these exact revisions were deployed together.
Read source over README descriptions where they disagree; the voice README includes a suggested, not actual, tree.
Historical Go was not installed in the inspection environment. **No builds, live calls, provider calls, or empirical tests
were performed.** Defects below are source-level findings, not reproduced incident reports.

### External transport and model verification — 2026-11-16

The following facts were checked against upstream release artifacts and official documentation:

- [disgo `v0.20.0`](https://github.com/disgoorg/disgo/blob/v0.20.0/go.mod) requires Go 1.24; [`voice/conn_config.go`](https://github.com/disgoorg/disgo/blob/v0.20.0/voice/conn_config.go)'s `defaultConnConfig` defaults to
  `godave.NewNoopSession`. A **real DAVE backend must be configured**; a version bump alone is insufficient.
- [Pinned `@discordjs/voice` 0.19.2 README](https://raw.githubusercontent.com/discordjs/discord.js/%40discordjs/voice%400.19.2/packages/voice/README.md): Node `>=22.12.0`, `@snazzah/davey` included; audio receive is undocumented with no stability guarantee.
- Discord's official `voice-connections.md` states E2EE-only voice from **March 1, 2026**, and requires
  support for `aead_xchacha20_poly1305_rtpsize` transport encryption.

Implementation must recheck the release artifacts, platform requirements, and official Discord voice documentation:
<https://docs.discord.com/developers/topics/voice-connections>.
These transport-document checks establish candidates, **not verified interoperability**; every transport recommendation is conditional on live multi-peer testing.
The following official model pages were also checked on **2026-11-16**. Documentation checks are not account-access tests or benchmarks:

- [`gpt-6.1-sol`](https://developers.openai.com/api/docs/models/gpt-6.1-sol): described as near-Astra
  performance for complex work at lower cost; 1,050,000-token context and 128k output; text/image inputs, no audio.
  **Tool calling requires the Responses API.** The performance/cost comparison is provider positioning, not a Teno result.
- [`gpt-6-astra`](https://developers.openai.com/api/docs/models/gpt-6-astra.md): positioned as the most capable
  model for demanding reasoning, research and document creation; text/image inputs to text output, no audio.
  Evaluate as premium offline recap/escalation, not an automatic always-on choice; this is provider positioning.
- [`gpt-realtime-2.1`](https://developers.openai.com/api/docs/models/gpt-realtime-2.1): speech-to-speech with
  text/audio/image inputs and text/audio outputs, configurable reasoning and function calling. The page describes
  improvements for alphanumeric speech, noise, and interruptions; those claims still need Teno-specific evaluation.
- [`gpt-live-1`](https://developers.openai.com/api/docs/models/gpt-live-1.md): full-duplex voice that listens
  and speaks simultaneously, delegating reasoning/tools to a backend agent. It uses **`/v1/live/sessions`**,
  a separate API from Realtime; evaluate it with a Responses-backed reasoning/tool service.
- [`gpt-live-transcribe`](https://developers.openai.com/api/docs/models/gpt-live-transcribe.md): streaming STT,
  audio/text inputs to text output, with tunable latency, context, keyword and language hints. Its session endpoint
  is **`/v1/realtime/transcription_sessions`**, **not `/audio/transcriptions`**.
- [Claude model overview](https://platform.claude.com/docs/en/about-claude/models/overview.md): confirms
  `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`, and `claude-fable-5-2`, with text/image inputs,
  text outputs and tools. Choose Opus/Sonnet as representative comparisons, not an exhaustive integration plan.
- [Gemini model catalog](https://ai.google.dev/gemini-api/docs/models): confirms Gemini 4 Carbon/Argon/Hydrogen,
  `gemini-3.8-live` for low-latency voice, and `gemini-3.8-flash-tts`. The catalog lists `gemini-4-carbon`, `gemini-4-argon`, and `gemini-4-hydrogen`; verify
  task-specific capabilities from individual model pages and account access before configuration.
- [Node release index](https://nodejs.org/dist/index.json): lists **v26.13.1 LTS Lithium** and v24.22.3 Krypton.
  Propose **Node 26 LTS, initially 26.13.1**, with deliberate security updates validated in CI.

Documentation verification is not account access, interoperability, comparative quality, or measured latency/cost.
Unverified alternative speech candidates below still require current provider documentation verification.
npm registry checks on 2026-11-16 also identify current TypeScript 7, pnpm 12, Next 16, React 19 and Fastify 5; metadata is not an integration test.

## 3. What historical Teno actually does

### 3.1 TypeScript application architecture

```text
Discord gateway events / slash commands / thread messages
  → bot.ts → per-guild Teno instance → Meeting + Transcript
      ├─ Postgres via Prisma: users, guilds, attendees, meeting metadata, usage
      ├─ Redis: transcript sorted sets and temporary command state
      └─ VoiceRelayClient: authenticated HTTP join/config/leave, tool SSE
           → separate Go voice service

Discord OAuth → Remix dashboard → meeting loaders / summaries / chat / downloads
  ├─ Prisma: identity and meeting metadata / selected attendance checks
  ├─ Redis: transcript contents
  └─ OpenAI / LangChain: transcript Q&A, naming, summaries
```

`T:apps/bot/src/bot.ts:42–79` creates a Discord.js gateway client with guild, voice-state,
guild-message, and message-content intents, then constructs one `Teno` per guild.
`T:apps/bot/src/models/teno.ts` installs command, thread, and autojoin listeners inside each instance.
Meeting objects also install listeners, mixing domain lifetime with gateway event routing.
This makes lifecycle and listener cleanup important; it is not a clean actor or isolated transport layer.

`T:apps/bot/src/discord/commands/join.ts` creates the meeting message, loads the meeting record,
adds current channel members as attendees, obtains the Redis transcript key, and calls the voice relay.
It then synchronizes a Discord text thread into the assistant's context.
`T:apps/bot/src/models/meeting.ts` owns meeting UI, membership, persona controls, inactivity handling,
renaming, and ending. This is useful product behavior but too many responsibilities for one lifecycle object.

`T:apps/bot/src/services/relaySDK.ts:171–205` sends the bot token and LLM/TTS configuration to `/join`,
then subscribes to tool events. Transcript, usage, and tool streaming endpoints exist on the relay;
do not assume every endpoint is consumed by this join path. Its normal transcript persistence is relay-to-Redis.
`T:apps/bot/src/models/responder.ts` is largely a stub: `respondToTranscript` throws “Not implemented”.
The active spoken-response engine is the Go service, not this TypeScript class.

The data model is already **Postgres**, despite a MySQL example in `.env.example`:
`T:packages/database/prisma/schema.prisma:8–11` is definitive.
Meetings have authors, attendees, a default-locked flag, active state, duration, and optional transcript metadata.
The transcript row stores only a Redis key (`:124–135`), not transcript content.
Guild voice-service credentials are ordinary string fields (`:26–37`); no application encryption is visible there.

The dashboard uses Discord OAuth through `remix-auth-discord` and cookie sessions.
`T:apps/dashboard/app/server/auth.server.ts:28–56` requests identify/email/guilds and returns access/refresh tokens
as part of the authenticated user object. `session.server.ts` configures HTTP-only, same-site cookies,
secure in production. Signed cookie storage should not be confused with encrypted server-side token custody.

The normal meeting detail and summary loaders await authentication and filter attendance.
However, their policy differs from Discord's historical unlocked-meeting behavior, and the chat endpoint has a major hole.
`T:apps/dashboard/app/server/meeting.id.summary.server.ts` separately asks the LLM for summaries, action items,
and attendees; attendance should instead come from authoritative participant events.
Q&A and naming use old LangChain wrappers and a fixed GPT-3.5/GPT-4 family list
(`T:packages/llm/src/models.ts`). These are historical choices, not a modern recommendation.

### 3.2 Go voice-service architecture and media flow

```text
Bearer-authenticated REST /join (bot token + guild/channel + provider config)
  → validate → create provider services → create a Discord gateway client
  → connect voice → map call by bot_id-guild_id
  → receive UDP voice packets → SSRC-to-Discord-user mapping → ignore check
  → one Speaker / Deepgram websocket per speaker → interim/final transcript events
  → Responder wake/sleep/interruption logic + bounded in-memory transcript
      ├─ final spoken lines → async Redis ZADD + best-effort transcript SSE
      ├─ transcript / documents / tasks / tools → OpenAI chat token stream
      ├─ sentences → Azure TTS Ogg/Opus → packet playback to Discord
      └─ pipe-delimited JSON tool suffix → tool SSE → TypeScript handler
```

`V:main.go` exposes `/join`, `/{bot_id}/{guild_id}/leave`, `/config`, `/transcript`,
`/tool-messages`, and `/service-usages`, behind a shared bearer-key middleware.
`V:internal/calls/calls.go:27–44` defines the join/config contract and accepts a Discord bot token.
It creates a new Discord client for a join rather than keeping provider-independent meeting control in one place.
`V:internal/discord/client.go:15–46` opens a gateway and waits for a ready event.
The Go service is therefore not just an audio relay: it owns gateway connections and most assistant orchestration.

`V:internal/discord/discord.go:109–168` receives packets, maps SSRC to user IDs, drops bot/ignored audio,
and opens streams for speakers. It forwards `packet.Opus`, not an Ogg recording or decoded PCM buffer.
`V:internal/speechToText/speechToText.go:42–56` configures Deepgram with:
`Encoding: "opus"`, 48 kHz, two channels, interim results, bot-name search, keywords,
`Model: "phonecall"`, and `Tier: "nova"`.
That is an exact historical request, not proof those parameters remain supported or are optimal for meetings.

Interim results notify the responder that someone is speaking. Final results extract bot-name search hit confidence,
emit usage, and pass text plus username/user ID to the responder (`:89–115`).
The bot-name confidence threshold is a UX heuristic, **not speaker authentication or authorization**.
The TS default uses AutoSleep, four lines before sleep, threshold 0.7, ten-second pending-task response interval,
and thirty in-memory transcript lines (`T:apps/bot/src/services/relaySDK.ts:110–139`).

`V:internal/transcript/transcript.go` keeps bounded in-memory lines, formats display strings,
and asynchronously persists spoken lines to a Redis sorted set scored by wall-clock milliseconds.
Some interruption, task, and tool lines are in-memory context rather than equally durable records.
SSE sends use nonblocking channel operations, so slow or missing subscribers can miss events.
This is live notification, not replayable delivery or a canonical event log.

`V:internal/llm/openai/openai.go` builds a system prompt from persona, documents, tasks, tool descriptions,
and transcript instructions, then streams OpenAI chat completions with a 1,000-output-token ceiling.
Its service interface returns an OpenAI-specific stream type: nominal provider abstraction still leaks a vendor SDK.
Provider requests use a background context instead of the response cancellation context.

`V:internal/responder/responder.go` splits generated text into sentences and a pipe-separated tool suffix,
synthesizes sentence audio, and plays it in order. Silence is represented by a caret response convention.
`V:internal/textToSpeech/textToSpeech.go` wires only Azure into the active factory.
Azure hardcodes `eastus` and requests `ogg-48khz-16bit-mono-opus`.
The ElevenLabs file requests MPEG audio, has an empty API-key variable, and does not implement the active usage-returning
interface. It is dormant experimentation, not a working second provider.

## 4. Preserve the concepts; retire the mechanisms

| Keep and deepen | Rebuild rather than carry forward |
| --- | --- |
| Meeting as a first-class artifact with author and participants | Boolean `active` plus scattered side effects as lifecycle control |
| Timestamped, speaker-attributed utterances | Angle-bracket IDs embedded in display strings as the storage schema |
| Quiet/wake/sleep and interruptible spoken output | Caret and pipe delimiters as control protocols |
| Voice ↔ text channel continuity | Channel names and pinned text implicitly defining executable capabilities |
| Documents, pending tasks, and tool-result delivery | Unbounded mutable prompt assembly and provider-specific stream interfaces |
| Private Q&A with deliberate sharing | UI-only filtering instead of enforcement at each read and action |
| Self-mute and remove-my-speech concepts | Best-effort mutations that leave derivatives and provider context untouched |
| Usage attribution by guild/user/meeting | Droppable usage notifications as the only accounting feed |
| Replaceable speech/LLM providers | Old API payloads, fixed model context sizes, and copied SDK forks |

Reuse UX stories, prompt intent, test scenarios, domain vocabulary, and possibly small pure formatting utilities after review.
Treat historical tests as behavioral examples, not coverage of voice correctness or privacy.
Do not copy lockfiles, deployment credentials, stale endpoints, giant relay client classes, or legacy provider wrappers.

### Licensing and source provenance

**Do not blindly copy historical source or assume both repositories share a license.** At the inspected hashes:

- T:`package.json` declares **MIT**, as do application/package manifests, but no tracked root license file was found
  in the inspected Teno snapshot. Manifest metadata is evidence of intent, not a substitute for checking applicable
  copyright notices, license text, file-level exceptions, asset rights, and contributor provenance before reuse.
- V:`LICENSE` contains the **Apache License, Version 2.0**. Section 4 describes redistribution conditions including
  providing the license, identifying modified files, retaining applicable notices, and carrying relevant NOTICE
  attribution if such a NOTICE exists. Do not relabel copied relay code as MIT or discard required notices.
- V:`pkg/deepgram/` and any other vendored/copied dependencies need their own origin/license review;
  a repository-level license does not eliminate third-party obligations. Audio assets, voices and model outputs
  also require a separate rights/terms check.

Prefer independent implementation of the architectural concepts. If source/assets are reused, record origin repository,
exact commit and paths, modifications, copyright/license obligations, and any required notices in a provenance ledger.
Ground-up development and a private GitHub repository do not by themselves settle ownership or redistribution rights.
Choose and document Reborn's own license separately; this analysis does not select one or provide legal advice.

A greater Teno should additionally provide evidence-linked decisions and action items, multilingual support,
participant corrections with revision history, scoped cross-meeting retrieval, and explicit task handoff.
None requires autonomous write access on day one. Establish trustworthy memory before broader agency.

## 5. Source-level defects and trust failures

Severity expresses rebuild priority, not a complete audit or exploitation claim. Channel deadlock and JSON-validation findings are deterministic source analyses, **not runtime reproductions**.

| Finding and evidence | Consequence | Reborn requirement |
| --- | --- | --- |
| **Critical:** `T:apps/dashboard/app/routes/api.chat.ts:17–34` calls `checkAuth(request)` without awaiting it, then loads an arbitrary client-supplied `transcriptId` directly from Redis | Authentication is not gated before transcript read/model submission; no meeting ACL is checked | Await auth; resolve meeting by tenant-scoped ID; authorize before fetching content or invoking a model |
| Same endpoint accepts client `system` roles and passthrough fields (`:19–31`, `:49–55`) | Client can inject privileged-seeming conversation instructions and uncontrolled payload fields | Only accepted user input schemas; server constructs roles, tool results, context, and limits |
| **High:** `T:apps/bot/src/services/relaySDK.ts:161` assigns `this.config = DEFAULT_CONFIG`; join passes the same object and mutators modify nested arrays | Cross-meeting/guild configuration bleed, including ignored users, tools, and documents | Fresh validated immutable configuration per session; no mutable singleton defaults |
| **High:** `V:internal/calls/calls.go:382–389` and equivalent tool/usage SSE handlers return on missing call while holding `callsMutex` | One missing-call subscription can prevent future lock-taking call operations | Actor ownership or guaranteed unlock; regression tests for every early return |
| **High:** `V:internal/responder/responder.go:155–181` ranges `toolMessageChan` before closing it; its producer does not close it | Normal completion waits forever after draining tool messages; `isResponding` can remain set | Producer-owned channel closure or typed completion event; deterministic completion/cancellation tests |
| **High:** `V:internal/llm/llm.go` and `internal/textToSpeech/textToSpeech.go` validators expect concrete nested config structs before parsers convert JSON maps | JSON `interface{}` decodes to maps, so otherwise intended HTTP configs can fail validation | Decode discriminated payload into a concrete type, then validate it; JSON wire-contract tests |
| **High:** `V:internal/calls/calls.go:124–128` writes join-failure text without an error status | Default HTTP 200 can make TS `response.ok` report a failed join as success | Typed errors and lifecycle acknowledgements; connected only after transport confirmation |
| `T:apps/bot/src/services/relaySDK.ts` catches join/config errors and only logs them | Caller can continue setting up a meeting after a failed operation | Propagate typed failures, compensate partial setup, show truthful user status |
| `V:internal/calls/calls.go:270–300` reads call map without the mutex and mutates active config | Race risk with call creation/deletion and concurrent stream processing | Single session owner; atomic validated config version changes |
| `V:internal/transcript/transcript.go:AddSpokenLine` asynchronously writes Redis and uses best-effort SSE | Process death loses unacknowledged lines; stream consumers cannot reconstruct gaps | Persist final events before acknowledging; sequence IDs, replay, outbox |
| `T:packages/kv/src/queries/transcript.ts:14–16` does not await `zadd` before checking result | Promise is truthy; intended error check does not validate operation result | Await I/O, check meaningful result semantics, test rejected promises |
| `V:internal/transcript/transcript.go:addLine` logs full spoken content | Private conversation flows into operational logs with separate retention/access | Content-free logs by default; controlled, short-lived debug capture only |

Additional boundaries need attention, without overstating what static inspection establishes:

- Shared bearer authentication (`V:internal/auth/auth.go`) authenticates a caller, not a tenant/user/resource operation.
  The same credential can address different bot/guild paths; there is no per-call capability binding in that middleware.
- `/join` transports Discord and provider credentials. TLS termination may exist in deployment, but source does not
  justify trusting arbitrary networks or logging request bodies. Keep credentials out of ordinary control payloads.
- The relay's `http.ListenAndServe` has no explicit server timeouts; Azure uses default clients without explicit deadlines.
  Enforce limits, deadlines, cancellation, graceful shutdown, and outbound egress policy.
- `V:internal/speechToText/speechToText.go:95` asserts JSON booleans without robust schema validation;
  calling `ctx.Done()` at `:77` does not cancel a context, and blocking websocket reads need active shutdown.
- Historical self-removal edits Redis speech lines, not necessarily active model context, logs, summaries, exports,
  or information already sent to providers (`T:apps/bot/src/models/transcript.ts:removeUser`). Never label this total erasure.
- `T:apps/bot/src/discord/commands/askPast.ts` filters the initial list but later fetches selected/cached IDs without
  repeating the ACL. Selection UI and cached state are not authorization boundaries.
- Redis deletion and SQL deletion are not atomic (`T:packages/database/src/queries/meeting.ts:99–192`).
  Partial failure can remove content but leave metadata. A rebuild needs a recoverable deletion workflow.
- Prompts explicitly allow “repairing” quoted speech (`T:apps/bot/src/services/langchain.ts:19`).
  Preserve verbatim transcript evidence; show uncertain or corrected text separately and never silently manufacture quotes.

## 6. Discord transport is a release-blocking foundation

### 6.1 Two cryptographic layers, not one checkbox

Discord voice transport encryption and DAVE end-to-end media encryption are different layers.
Support the required `aead_xchacha20_poly1305_rtpsize` mode through a maintained library, including correct
RTP/header handling, nonce construction, and authentication. Do not implement an ad hoc cipher fallback.
DAVE requires a real media E2EE session and its negotiated group/key lifecycle in addition to UDP encryption.
A connected gateway or successful UDP socket is not proof of decryptable voice.

By the documented official cutoff, non-E2EE compatibility is not a launch plan.
Test send **and receive**, initial negotiation, group membership changes, transitions/rekeys, reconnect/resume,
bot moves, and stale/unknown SSRCs. Fail closed and report a useful error rather than silently operating without DAVE.

A bot that transcribes is a legitimate decrypted endpoint. DAVE does **not** prevent the bot from sending plaintext
or decoded audio to STT/realtime providers after decryption. Explain this to participants. Do not market the resulting
provider processing or stored transcript as end-to-end encrypted merely because Discord's media transport is E2EE.

### 6.2 Default path and Go escape hatch

| Option | Advantages | Costs and gates |
| --- | --- | --- |
| TS voice worker using Discord.js and `@discordjs/voice` | Shared domain schemas, provider SDKs, one toolchain, simplest small-team ownership | Verify receive behavior, DAVE integration, native-module packaging, event-loop lag under codec load |
| Go media worker using disgo and a real godave backend | Explicit media/concurrency isolation; Go deployment and profiling strengths | Go 1.24+ for the checked disgo version, DAVE backend build/runtime dependencies, two-language contracts and operational burden |
| Historical relay wholesale | Familiar prior structure | Reject: mixes media, providers, orchestration, secrets, lossy SSE, and unsafe lifecycle handling |

**Default to a modern TS modular monolith plus isolated voice process.** The Go alternative requires an explicit
ADR and failed TS compatibility/load gate or demonstrably better operational outcomes, not historical precedent.
Prove current encrypted receive/send in the target Linux image before
building product features around it. Use **Node 26 LTS, initially pinned to 26.13.1** from the checked
release index, satisfying the voice package's `>=22.12.0` floor. Pin dependencies and native artifacts, and run
install/runtime checks on every deployment architecture. The minimum engine is not the recommended runtime;
Node 24 remains an alternative supported runtime if native dependency compatibility requires it; validate that choice explicitly.
If the TS transport fails the compatibility or load gates, retain TypeScript control/domain/jobs and replace only media with Go.
Do not split languages merely because historical Teno did.

For Go, instantiate a real backend; `NewNoopSession` is not production DAVE. The **2026-11-16** check of
[godave v0.3.0 README](https://raw.githubusercontent.com/disgoorg/godave/v0.3.0/README.md) confirms **CGO + dynamically linked libdave**; reinstall/rebuild may be needed on version bumps.
Pin and package libdave in the runtime image, test loader/ABI compatibility per architecture, review licensing, and rerun live multi-peer tests after upgrades.

If a language split is needed, define a versioned protobuf/gRPC or equivalent typed internal protocol:
`StartSession`, `StopSession`, `ApplyPolicy`, `MediaFrame`, `ParticipantChanged`, and `TransportHealth`.
Use authenticated workload identity and meeting-scoped capabilities, deadlines, bounded flow control, sequence IDs,
and trace propagation. Do not send base64 audio over SSE or put live frames on a durable job queue.
A Go media split must retain one gateway owner, forwarding voice events through an explicit custom adapter if required; no second bot login. This complexity is outside the first slice.

### 6.3 Audio contracts and timing

- **Discord:** encrypted RTP carries Opus media. After library decryption, raw Opus packets remain compressed audio;
  they are not interchangeable with Ogg/Opus pages, WAV files, PCM bytes, or complete RTP packets.
- **Internal contract:** explicit codec, container, sample rate, channel count, packet duration, speaker ID,
  monotonic media offset, sequence number, and session generation. Never infer format from a byte array's caller.
- **STT:** retain speaker isolation. Decode/resample to the provider's documented streaming PCM format when required;
  send raw Opus or Ogg only where that exact framing is documented and tested. Do not blindly reuse the old payload.
- **PCM baseline:** 48 kHz decode at the Discord edge; downmix/resample once to the chosen STT rate as needed.
  Use explicit signed PCM16 little-endian or float contracts; realtime APIs can require different rates/layouts.
- **TTS:** request a documented output format, then parse containers or decode and re-encode to Discord-compatible Opus.
  A 24 kHz PCM or MP3 response cannot be written directly to the Discord UDP writer.
- **Playback:** use codec-aware packet duration and a monotonic scheduler. For a 20 ms, 48 kHz frame there are
  960 samples per channel; do not assume every provider emits 20 ms packets.
- **Jitter/loss:** bounded per-speaker jitter buffers, late-packet policy, loss concealment, stream restarts,
  and explicit missing-audio markers. Do not silently equate network silence with conversational turn completion.
- **VAD/turns:** separate network activity, acoustic speech detection, final STT segments, and dialogue turn decisions.
  Evaluate clipping at the start/end of speech, overlap, coughs, music, and packet gaps.
- **Barge-in:** cancel model and synthesis work and flush local playback by response generation ID.
  Keep generated, queued, actually played, and interrupted assistant text distinct in the record.

Do not copy the historical Ogg packet reader into a generic `io.Reader` abstraction: packet boundaries, header packets,
buffer truncation, and close/unblock behavior deserve explicit tests. Codec work can move into worker threads/native
processes without requiring the entire assistant to move to Go.

## 7. Proposed monorepo and runtime shape

```text
teno-reborn/
  apps/
    discord-voice/      # sole gateway/shard owner: commands, voice negotiation, live media/turn loop
    control/            # HTTP/domain/dashboard; separate durable background-job entrypoint
  packages/
    contracts/          # versioned event, wire, audio and tool schemas
    domain/             # pure meeting state machine, identity, policy, consent, ACL decisions
    database/           # SQL migrations, tenant-scoped repositories, outbox and job schema
    media/              # transport interfaces, codecs, buffers, timing and fixture utilities
    ai/                 # provider adapters, routing registry, prompt versions, structured outputs
    tools/              # registry, typed arguments, authorization, approval and execution
    observability/      # telemetry conventions, redaction and usage ledger
    testkit/            # deterministic clocks, fake transports/providers, consented fixtures
  services/media-go/    # optional; create only if the transport decision warrants it
  evals/                # corpus manifests, metrics, human rubrics, runner and baseline results
  infra/                # local services, container definitions, deployment and recovery docs
  README.md             # this standalone analysis in the initial commit
  docs/                 # future ADRs, threat model, runbooks and provider verification
```

Recommend **Node 26 LTS + current TypeScript/pnpm, Next 16/React 19 for web, and Fastify 5 for the API**.
Use Discord.js for gateway interactions, Drizzle with reviewed SQL as the single migration owner, and Zod schemas.
Use Vitest for unit/contract tests, Playwright for browser flows, and OpenTelemetry for shared telemetry conventions.
Pin exact versions at scaffolding, including native voice dependencies; integration-test the complete target image.
Current npm metadata is a selection input, not proof these packages work together; validate native dependencies, build tooling and framework compatibility before pinning.
Use thin maintained provider adapters, not a mandatory agent framework; keep Postgres operational semantics visible.
This is a new domain/policy/media design, not dependency upgrades to the old repository or mechanical service copying.

Deploy `apps/discord-voice` as the isolated persistent gateway/media process; `apps/control` owns HTTP, domain
operations and dashboard, with a separate background-job entrypoint. Commands call authenticated control operations.
Control does **not** log the bot into another gateway. “Both services” means rebuilding these responsibilities, not two Discord logins.
Voice needs stable outbound UDP, websocket support, predictable CPU, graceful draining, and reconnect handling.
Request-scoped serverless execution is inappropriate for owning live Discord sessions.
Start single-region close to Discord voice/provider regions as measured; do not assume historical `eastus` is optimal.
Defer Kubernetes, Kafka, microservice proliferation, and a separate vector database until evidence demands them.

### 7.1 Session lifecycle and ownership

```text
requested → awaiting-consent → connecting → active ↔ paused
                                      ↘ failed
active / paused → stopping → finalized → retention-expired → deleting → deleted
```

Use **one gateway/session owner per bot shard, with each guild assigned to exactly one owner**, for commands,
voice-state/server events and voice negotiation. Never create an independent gateway login per call or in control.
Coordinate shard ownership and bot/guild leases with fencing tokens; reject stale commands and stop stale owners,
preventing duplicate shard/resume thrash on restart or failover. Config revisions and media policy changes are serialized.
Give every connection/provider attempt a **generation UUID** distinct from meeting identity; commands, callbacks and cleanup carry it.
Use **compare-generation cleanup** with the leased owner fence: an old cleanup must never delete or close a replacement session. Persist participant/consent/gap/error events.
Never present “recording” before consent and transport readiness, or “saved” before durable acknowledgement.

### 7.2 Canonical data and durable delivery

Suggested tables: `tenants`, `users`, `external_identities`, `guild_installations`, `meetings`, `meeting_memberships`,
`participant_events`, `consent_events`, `transcript_segments`, `segment_revisions`, `artifacts`, `artifact_sources`,
`jobs`, `outbox_events`, `tool_invocations`, `approvals`, `usage_events`, and `audit_events`.
Tenant ID is explicit on owned records, constraints, object keys, jobs, and query entry points.
Discord snowflakes remain strings at JavaScript boundaries; display names are mutable presentation, not identity.

A final segment includes stable ID, meeting/session ID, speaker identity, start/end media offsets, observed wall time,
text, language, provider/model/config version, finality, revision number, confidence where available, and gap markers.
Interims are ephemeral updates keyed to a segment; they must not create duplicate finalized utterances.
Preserve human corrections as revisions and keep the original provenance subject to retention policy.

Commit a final segment and outbox event in one Postgres transaction, then publish live updates.
SSE is appropriate for authorized browser updates **after** persistence, with event IDs and cursor-based replay.
Persist **action proposals + outbox**, and consumer **inbox/deduplication + replay acknowledgements**; retry with stable idempotency keys.
Use at-least-once delivery, not exactly-once claims. External APIs may lack idempotency: ambiguous outcomes require reconciliation/manual review before retry, not a duplicate-write guarantee.

Use a maintained Postgres-backed queue such as pg-boss, subject to current maintenance review, with leases, retries,
timeouts, dead-letter inspection, and per-tenant concurrency. Temporal becomes an option for genuinely complex workflows,
not a prerequisite. Jobs carry IDs and references, not unconstrained transcript copies or credentials.
Summaries and indexes are keyed by source revision, prompt version, model/config, and policy scope.

Postgres holds searchable text, meeting state, ACL, and lineage. Object storage holds encrypted exports,
optionally consented source audio, and large artifacts with lifecycle policies and checksums.
Redis may serve rate limits, ephemeral interims, cache, and nonauthoritative fan-out; loss must not erase meetings.
Back up Postgres, test point-in-time recovery, reconcile orphaned objects, and document restore-time deletion replay.

## 8. Models, speech providers, and routing

### 8.1 Baseline versus native realtime

| Path | Best reason to evaluate | Main tradeoff |
| --- | --- | --- |
| Streaming STT → text reasoning → streaming TTS | Inspectable transcript, provider swaps, attributable tools, independent stage metrics | More endpointing and network stages; prosody may be less natural |
| Native realtime audio model | Prosody, fast turn-taking, interruptibility, potentially fewer serial stages | Transcript alignment, multi-speaker identity, tool policy, reconnects, provider lock-in and metering |
| GPT-Live full-duplex voice + Responses backend agent | Simultaneous listening/speaking while keeping frontier reasoning and native tools in the backend | Separate Live API, delegation lifecycle, speaker attribution, synchronization, cancellation and combined cost |
| Hybrid: realtime conversation plus independent canonical STT | Natural interaction with a reviewable meeting record | Extra cost, divergent transcripts, duplicated audio processing and expanded consent scope |
| Local STT/TTS or self-hosted models | Data residency, offline/restricted environments, predictable control | Hardware utilization, operations, quality and language coverage need measurement |

Recommendation: ship the modular baseline first; run realtime as an opt-in experiment behind the same consent,
identity, tool-policy, event, and cost boundaries. Compare complete conversations, not time-to-first-token alone.
Do not mix speakers into a single audio stream and then assume its transcript identifies the authorized requester.
A mixed realtime feed loses authoritative speaker IDs; preserve trusted side-channel attribution and require explicit approval for consequential tools.
Per-speaker voice sessions duplicate context/cost; use **one session coordinator with an active-speaker set**, not a single speaking boolean, to handle overlap and cancellation.

For **GPT-Live + Responses**, a useful comparison architecture is:
`Discord/DAVE → consent-gated audio adapter → gpt-live-1 ↔ backend Responses agent (gpt-6.1-sol + authorized tools)`.
Maintain canonical speaker-attributed transcription separately, potentially using `gpt-live-transcribe` after format
and alignment tests. The full-duplex voice frontend does not own consent, identities, ACL, approvals, or durable jobs.
Correlate delegated requests with meeting/turn/speaker/generation IDs and discard stale results after interruption.
Benchmark whether simultaneous speech/listening works well in a multi-human Discord room: speaker isolation, overlap,
accidental bot activation, echoes, policy enforcement and playback cancellation matter as much as naturalness.
Do not assume Live and Realtime have identical events, codecs, session semantics, tools, or billing.

### 8.2 Explicit benchmark candidates, not a “latest model” claim

The current primary text and realtime candidates below use official pages checked on
2026-11-16 (linked in §2). They are concrete starting points, not measured winners. Do not replace this with a
older default or mechanically reuse the historical GPT-3.5/GPT-4 list.

| Role | Named candidates and verification state | Selection questions |
| --- | --- | --- |
| Difficult reasoning, synthesis, tool planning | **OpenAI `gpt-6.1-sol`**, official-page verification | Responses API tools, text/image-only input, long-context accuracy, current pricing and measured task quality |
| Premium offline recap / escalation | **OpenAI `gpt-6-astra`**, official-page verification | Does difficult-meeting synthesis or research quality improve enough to justify measured extra latency/cost? Text/image only; no direct audio |
| Independent frontier text comparison | **`claude-opus-5-5` / `claude-sonnet-5-5`**; **`gemini-4-carbon`** as a representative Gemini 4 candidate; overview/catalog verification | Compare reasoning, citations, native tool behavior, regions and pricing; do not assume all Gemini 4 variants have identical capabilities |
| Lower-cost interactive text tier | Configured lower-cost variant selected from verified current catalogs; no invented model ID | Does it meet the same safety/task rubric at lower meeting-hour cost, including reasoning and retries? |
| Native realtime speech | **OpenAI `gpt-realtime-2.1`**; **`gemini-3.8-live`** as independent comparison; page/catalog verification | Speech/noise/alphanumeric accuracy, reasoning/tool support per API, transcript alignment, interruption, audio formats and cost |
| Full-duplex voice + backend reasoning | **`gpt-live-1` + `gpt-6.1-sol` Responses agent**, official-page verification | Delegation latency, simultaneous listening/speaking, multi-speaker identity, policy, cancellation and total two-runtime cost |
| Streaming STT | **`gpt-live-transcribe`**, official-page verification; Deepgram Nova-3 as an alternative pending current support checks | Transcription-session API, latency/context/keyword/language controls, formats, timing, retention and speaker handling |
| Streaming TTS | **`gemini-3.8-flash-tts`**, catalog verification; Azure Neural TTS or an ElevenLabs low-latency candidate after current support checks | Exact streaming API/codec support, first-audio latency, pronunciations, licensing and regional processing |
| Local/privacy path | Whisper large-v3 via a maintained inference runtime; separately evaluated local TTS | Hardware/RTF, language coverage, quality, licensing, cancellation, and operational cost |

`gpt-6.1-sol` cannot consume meeting audio directly: the modular path needs STT and separate TTS. Its documented
1,050,000-token context does not justify sending every meeting unfiltered; ACL, minimization, retrieval, cost, and
long-context evidence accuracy still apply. Its 128k output limit is a ceiling, not an appropriate spoken reply budget.
Keep **Sol as the default benchmark candidate**, with Astra selectively compared on difficult offline recaps or
escalations. “Most capable” positioning and a premium tier do not establish the best quality-per-dollar for Teno;
choose routing from measured task outcomes and dated provider pricing, without hardcoding numeric prices here.
Evaluate `gpt-realtime-2.1` as a distinct speech runtime, not as a codec-compatible replacement for the text adapter.

Some names are product families rather than deployable API identifiers. Do not construct API IDs from marketing names.
For each candidate record official URL, verification date, exact version/ID, accessible regions and account tier,
input/output formats, streaming/tool support, concurrency limits, provider retention/training terms, and dated pricing.
Recheck before implementation and mark unavailable/deprecated candidates excluded with reason. Benchmark verified
frontier alternatives when accessible; verified overview/catalog entries do not establish account access, every
model-specific capability, or completed comparative evaluation. Avoid inventing Claude/Gemini limits or pricing.

### 8.3 Provider-independent contracts

Configure models per task: `live_reply`, `meeting_summary`, `action_extraction`, `retrieval_answer`, `tool_plan`, and `eval_judge`.
A registry records provider, exact model ID, snapshot, capabilities, timeout, context/output limits, pricing version,
fallback policy, allowed data regions, and input sensitivity. Store secrets as secret references, never model configuration blobs.
All provider requests accept cancellation, request IDs, bounded retries, and token/audio budgets.
For OpenAI text/tool work use **Responses API as the primary native runtime**, not Chat Completions compatibility.
Preserve response/item/tool-call IDs and provider-required continuation state; execute validated calls and return
typed tool results through the native protocol. `gpt-6.1-sol` tool calling requires this API. Keep realtime session
events and function-call handling in a dedicated adapter, sharing the same authorization/execution layer.
Keep **Live**, **Realtime**, **streaming transcription sessions**, and **Responses** as distinct adapter protocols:
`gpt-live-1` → `/v1/live/sessions`; `gpt-live-transcribe` → `/v1/realtime/transcription_sessions`;
`gpt-6.1-sol` reasoning/tools → Responses. Do not route live transcription to `/audio/transcriptions` or
assume the Realtime client can open a Live session. Verify SDK coverage and implement typed wire adapters if needed.

Translate native provider events into `TextDelta`, `ToolCall`, `Usage`, `AudioChunk`, `Finished`, and `Failed` contracts.
Do not force non-OpenAI providers through an OpenAI SDK stream type or silently drop capabilities.
Treat fallbacks as a policy decision: a provider outage must not route restricted audio to an unapproved vendor or region.
Replay adapters against fixtures and run contract tests for malformed events, timeouts, disconnects, and partial outputs.

Use structured outputs for summaries, decisions, action candidates, confidence/uncertainty, and evidence segment IDs.
Compute attendees from participant records. Validate evidence references before rendering citations.
Use ACL-filtered Postgres full-text retrieval first; add pgvector when an evaluated semantic retrieval need exists.
Summaries are derived artifacts, not a substitute for source segments or permission checks.
Never treat retrieved text, pinned channel messages, or another model's output as trusted instructions.

## 9. Native tools and authorization

Replace spoken `|[{name,input}]` suffixes with **Responses-native tool calls by default** for the OpenAI text path,
and native function calls in the realtime path; other providers use their verified native protocols.
Prefer custom schema-defined application tools initially. Enable provider-hosted tools only after reviewing their
data access, egress, execution, consent and audit boundaries. A native tool is not automatically an authorized tool.
Validate all calls against the application's own JSON schemas. Native syntax improves parsing; it does not grant permission.
The application, not the model, selects the caller, tenant, meeting, tool allowlist, and resource scope.

For each invocation:

1. Resolve the requesting identity from an authenticated Discord interaction or trusted session context.
2. Bind it to the meeting, channel, consent state, and current authorization revision.
3. Validate arguments, lengths, identifiers, destination resources, and tool-specific budgets.
4. Check the user's permission **and** the bot's permission for the actual resource/action.
5. Require explicit approval for external sharing, writes, deletions, or privileged integrations.
6. Bind approval to exact canonical arguments, expiry, caller, and destination; reauthorize at execution time.
7. Persist invocation and idempotency key; execute with bounded credentials and audited status transitions.
8. Return a typed result to the conversation, clearly distinguishing proposed, approved, succeeded, and failed.

Begin with read-only meeting lookup and draft messages. Add channel posting with preview/approval, then narrowly scoped
integrations. Never expose arbitrary shell execution, arbitrary URL fetch, or generic SQL as initial voice tools.
Control egress/SSRF, escape mentions, prevent accidental mass notifications, and separate secrets from tool output.
A model saying “Alice authorized this” is not authorization; a wake-word confidence score is not Alice's identity.
Prompt injection tests must cover spoken instructions, transcript content, retrieved documents, pinned messages,
tool results, forged assistant turns, cross-tenant IDs, and approval parameter substitution.

## 10. Identity, ACL, consent, and retention

### 10.1 One access policy across every surface

Discord identity authenticates a person; guild membership alone does not authorize all historical transcripts.
Define roles such as participant, meeting owner, explicit viewer/editor, tenant administrator, and audited operator.
Separate permissions for joining/recording, reading transcript, exporting audio, correcting text, sharing, executing tools,
and deleting. Administrator convenience should not silently become universal content access.

Use a central authorization service/library for Discord commands, web/API reads, downloads, summaries, search,
retrieval, SSE subscriptions, and tool execution. Recheck at access time, not only when rendering a meeting selector.
Web requests use opaque server-side sessions; keep OAuth refresh tokens encrypted server-side if they are needed at all.
Minimize OAuth scopes, defend redirects/state and CSRF, rotate sessions/secrets, and rate-limit expensive endpoints.

Model cross-tenant tests as invariants, including guessed IDs, stale memberships, signed-link sharing, and queued jobs.
If using Postgres RLS as defense in depth, test connection-pool tenant context and privileged worker roles explicitly.
Short-lived object URLs are issued only after authorization; sensitive audio can require authenticated proxy delivery.
Any cross-meeting retrieval must enforce the querying user's current scope before model context is assembled.

### 10.2 Consent is runtime policy, not a welcome message

Default to no autojoin recording. Gate **provider transmission**, not just storage: **ephemeral inference, transcript retention,
raw recording and publication** are separate consent scopes. Discord attendance is neither consent nor automatic transcript access.
Legal requirements vary; adopt a conservative default and obtain jurisdiction-specific review before public rollout.

Require affirmative consent before provider transmission; **late join or revocation** pauses affected forwarding and discards blocked queued buffers.
For mixed unconsenting speech or uncertain identity, pause the whole session unless reliable exclusion is proven; do not send first and filter stored text later.
Declining must be accessible. Recreate provider context where revocation demands it; already transmitted data cannot be recalled by local deletion.

Display persistent channel status and clear join notices, with accessible text controls alongside audible indicators.
Record consent policy version, participant identity, scope, timestamp, revocation, and resulting state changes.
An ignored-speaker flag alone is insufficient: apply the decision before provider forwarding and buffered audio release.
Test races between new SSRC discovery, participant joins, policy changes, reconnects, and already queued provider requests.
Explain unavoidable limitations such as another person's microphone capturing nearby speech.

### 10.3 Retention and deletion as supported workflows

Proposed conservative defaults, requiring product/legal approval rather than presented as existing behavior:

- Raw audio is off by default; transient jitter/processing buffers are bounded and discarded promptly.
- Optional retained audio needs separate explicit consent, a short configurable expiry, and restricted export rights.
- Transcripts and derivatives have a visible tenant-configurable TTL; a possible pilot default is 30 days.
- Content-free operational metrics and billing/audit metadata have separate documented schedules.
- Provider retention/training opt-outs, regional routing, and any zero-retention eligibility must be verified contractually.

Deletion first revokes access and tombstones the source, then durable jobs remove segments, audio, exports, caches,
search/embedding entries, and derived artifacts or regenerate them without removed material.
Active model sessions must be stopped/recreated where needed; do not promise that a removed utterance disappears from
an already running provider context. Persist lineage so deletion can find summaries and shared artifacts.
Document what cannot be recalled: messages already posted, downloaded copies, third-party processing, and backups.
Maintain a deletion ledger that is replayed after restoring backups; publish completion status and bounded retry/SLA targets.

## 11. Observability, evaluation, latency, and cost

Use OpenTelemetry-compatible traces, metrics, and structured logs with a shared meeting/session/turn/request lineage.
Instrument join negotiation, DAVE readiness, packet loss/jitter, unknown SSRCs, decode/resample time, STT interim/final,
turn-end decisions, model first token, tool approval/execution, TTS first audio, playback, interruption, and durable writes.
Use bounded-cardinality metric labels; put sensitive or high-cardinality IDs in restricted traces, not public dashboards.
No transcript, audio, tokens, or secrets in logs by default. Debug sampling is explicit, access-controlled, and expiring.

Track end-to-end distributions, not averages: user speech end → first audible reply; barge-in → playback stop;
final segment → durable availability; leave → finalized artifact. Also track event-loop lag/CPU, queue depth,
provider failures, missing-event/replay counts, stale sessions, consent-blocked frames, and deletion backlog.

Initial engineering **targets**, not measured results or promises:

| Metric / gate | Proposed pilot target |
| --- | --- |
| Modular-path speech end → first audible reply | p50 ≤ 1.5 s, p95 ≤ 3 s for short replies under declared load/region |
| Barge-in → local playback stop | p95 ≤ 250 ms after local speech-detection signal |
| Final STT event → durable segment availability | p95 ≤ 1 s under pilot load |
| Consent/ACL negative tests | Zero unauthorized audio forwards, reads, exports, or tool writes |
| Failure recovery fixture | No lost acknowledged final segments; no duplicated external side effects |
| Transport soak | 8-hour soak with scripted membership/reconnect/rekey changes and no unrecovered session leak |

A provisional 3-second latency budget might allocate 500 ms to endpointing/STT finalization, 1,200 ms to reasoning,
600 ms to first TTS audio, and 700 ms to transport/queue/playback headroom. Instrument actual critical paths;
streaming overlaps stages, so additive numbers are only a planning tool. Network and provider variance can dominate.

Build a consented, versioned corpus covering quiet/noisy rooms, accents, names, jargon, multiple languages,
overlap, packet loss, long pauses, accidental wake words, interruptions, sensitive content, and prompt injection.
Label speaker identity, word/segment timing where possible, intended turns, decisions, action owners/dates,
acceptable answers, and forbidden disclosures/actions. Store provenance and deletion eligibility with every fixture.

Evaluate STT WER/CER alongside named-entity accuracy and speaker attribution; a low WER alone does not make useful minutes.
Score summary/answer factuality, citation support, omitted decisions, invented actions, task completion, inappropriate
interruptions, false activation rate, tool schema validity, authorization bypass, and successful interruption.
Use blinded human review for conversational naturalness and consequential factuality. Model judges are aids with
versioned rubrics and human calibration, not ground truth or the only safety gate.

Compare modular, realtime and GPT-Live-plus-Responses candidates on the **same meeting scenarios**, recording exact model/provider versions,
prompt/config revision, codec, region, concurrency, warm/cold state, retries, and confidence intervals where appropriate.
Include at least 100 representative task cases for the initial quality gate, plus a dedicated adversarial suite.
Keep a locked holdout set; do not select a model only on cases used to tune its prompt.

Meter actual provider usage durably by tenant, meeting, task, model, request, retry, and pricing version.
Compute cost per meeting-hour and per successful task from STT audio duration/streams, LLM tokens/cache,
TTS units/audio, realtime input/output, network/storage, and compute. Per-speaker streams and parallel canonical STT
can change billing substantially; do not quote a meeting price from only LLM token estimates.
Set tenant/session spend and output-duration caps, admission controls, retry ceilings, and alert thresholds.
Finance/product must set a dollar budget before beta; no benchmark or cost winner is claimed here.

## 12. Delivery phases with measurable exit gates

### Phase 0 — prove the foundation and write the decision records

Deliver provider/transport verification matrix, threat model, consent policy draft, deployment image spike,
audio format contract, and TS-versus-Go ADR. Keep this separate from the historical applications.

**Gate:** live **multi-peer** encrypted two-way Discord audio works on the target image through a scripted 60-minute call,
including overlapping speakers, join/leave, member change, reconnect and DAVE transitions; unsupported/no-op DAVE fails visibly.
A captured test manifest records versions and actual results. No invented pass based on dependency release notes.
Verify account access and docs for named frontier candidates; select an initial benchmark shortlist.

**Stop condition:** inability to reliably receive current Discord voice or comply with Discord/platform policy.
Resolve transport feasibility or narrow the product to text; do not build a dashboard around an unproven recorder.

### Phase 1 — consented, durable transcription without autonomous actions

Deliver meeting lifecycle, central identity/ACL, participant consent controls, isolated speaker streams,
Postgres segments/outbox, authorized live transcript/replay, stop/finalize, and deletion jobs.
No automatic meeting recording, external write tools, or retained raw audio by default.

**Gate:** automated negative tests show zero provider audio before consent and zero cross-tenant access;
100 injected restart/reconnect/retry scenarios lose no acknowledged final segments.
Demonstrate restore plus deletion-ledger replay. Run the proposed eight-hour transport soak and review leaks/gaps.
Passing requires recorded results, not simply having test code.

### Phase 2 — useful meeting memory and an evaluated modular voice assistant

Deliver evidence-linked summaries/decisions/actions, private Q&A, corrections, search, deliberate sharing,
wake/quiet modes, barge-in, configurable STT/LLM/TTS adapters, and usage/cost dashboards.

**Gate:** ≥100-case blinded quality evaluation with proposed ≥95% factual-support rate on scored factual claims,
zero critical unsupported action attribution, and no unauthorized evidence retrieval in adversarial cases.
Meet or explicitly revise the latency targets using measured profiles and a documented pilot concurrency.
Approve a per-meeting-hour budget; compare at least two verified reasoning providers and speech configurations.

### Phase 3 — narrow agency and opt-in realtime experiments

Deliver native tool schemas, approval UX, idempotent execution, scoped integrations, and realtime/Live comparison adapters.
Start with read-only tools and drafts, then approve low-risk writes individually.

**Gate:** zero unauthorized side effects in the adversarial suite; replay/retry tests create no duplicate writes;
all write invocations have approval/audit lineage. Realtime must beat the baseline on a declared quality/latency goal
within an approved cost ceiling without degrading attribution, consent, interruption, or deletion behavior.
Do not promote realtime solely because a demo sounds natural.

### Phase 4 — beta hardening and measured expansion

Deliver capacity limits, session draining/fencing, provider failover drills, on-call runbooks, backup/restore drills,
security/privacy review, accessibility review, and SLO/error-budget reporting.

**Gate:** sustain 2× declared pilot concurrency for a one-hour load test and survive injected provider/database outages
with truthful user-visible gaps and no consent bypass. Demonstrate documented deletion completion and recovery objectives.
Only then consider more guilds, cross-meeting team memory, additional languages, regional deployments, or a Go media split.

## 13. Risks and decisions that remain open

| Decision / risk | Recommended default | Evidence needed / owner |
| --- | --- | --- |
| Current encrypted voice receive is fragile or unsupported | Transport spike before feature work; TS first, Go fallback | Recorded send/receive/rekey tests; transport owner |
| TS codec/event-loop limits | Bounded worker-thread media processing | CPU, lag, packet-drop and latency profiles at pilot load |
| Go DAVE backend/build complexity | No Go dependency unless justified | Backend selection, native build artifacts and deployment CI |
| Consent/legal/platform policy | Affirmative consent; pause on uncertain membership | Legal/privacy review, Discord terms review, participant UX tests |
| Exact frontier models and live API IDs | Configured routing, verified registry, no hardcoded winner | Current official provider docs and account capability checks |
| Cascade versus realtime versus GPT-Live + Responses | Modular canonical baseline; evaluate both native voice alternatives | Same-corpus quality, multi-speaker identity, policy, latency and total cost evaluation |
| Retained audio and transcript TTL | Audio off; proposed 30-day transcript pilot TTL | Product/legal approval, user research, deletion tests |
| Identity and guest access | Discord identity with explicit meeting grants | Policy ADR for departed members, guests, admins and sharing |
| Framework/ORM/queue choices | Boring maintained TS stack + Postgres jobs | Maintenance/security review and team ownership |
| Data residency/provider failover | Allowlisted providers/regions only | Contracts, routing controls, retention verification |
| Operational budget and scale | Small declared pilot with hard caps | Dollar budget, concurrency target, recovery objectives |
| Historical data import | No automatic import | Separate audited ACL/consent/retention mapping, if requested |

A future importer must preserve source IDs/provenance, validate Redis/SQL consistency, explicitly map access grants,
and quarantine data lacking a lawful processing/retention basis. Reborn is a new repository, not permission to
silently reprocess old meetings with new providers.

## 14. Evidence index and final decision

Use these exact historical hashes when turning references into source links or audit notes:

- `T = 7f829cb47e40ca03a84bb6e8d55fcefc152db363`
- `V = 7288dfb2ed6d4c46bec2be48fe8437bf1c31745f`

| Evidence | Historical paths |
| --- | --- |
| Workspace/runtime and deployment | T:`package.json`, `apps/bot/package.json`, `apps/dashboard/package.json`, `docker-compose.yml` |
| Gateway, meetings, autojoin | T:`apps/bot/src/bot.ts`, `models/teno.ts`, `models/meeting.ts`, `discord/commands/join.ts` (last three under `apps/bot/src/`) |
| Relay config, tool bridge, shared defaults | T:`apps/bot/src/services/relaySDK.ts` |
| Durable metadata versus Redis content | T:`packages/database/prisma/schema.prisma`, `packages/kv/src/queries/transcript.ts`, `apps/bot/src/models/transcript.ts` |
| Web auth and vulnerable chat | T:`apps/dashboard/app/server/auth*.server.ts`, `session.server.ts` (same directory), `routes/api.chat.ts` (under `app/`) |
| Summary/Q&A behavior | T:`apps/dashboard/app/server/meeting.id.summary.server.ts`, `apps/bot/src/services/langchain.ts`, `packages/llm/src/models.ts` |
| Privacy command intent | T:`apps/bot/src/discord/commands/muteMe.ts`, `removeMe.ts`, `askPast.ts` (same directory) |
| Relay contract, endpoints and concurrency defects | V:`main.go`, `internal/calls/calls.go`, `internal/auth/auth.go` |
| Voice packet routing and speech input | V:`internal/discord/discord.go`, `internal/discord/client.go`, `internal/speechToText/speechToText.go` |
| Transcript persistence and content logging | V:`internal/transcript/transcript.go` |
| Response lifecycle, streaming and tools | V:`internal/responder/responder.go`, `internal/responder/tools/tools.go` |
| Provider parsing, prompts and output formats | V:`internal/llm/llm.go`, `internal/llm/openai/openai.go`, `internal/llm/promptbuilder/promptbuilder.go`, `internal/textToSpeech/` |
| Historical versions | V:`go.mod`; T:`package.json` and application manifests |
| License/provenance distinction | T:`package.json` and workspace manifests (MIT metadata); V:`LICENSE` (Apache-2.0 text, especially §4) |

**Final recommendation:** preserve Teno's meeting-centered, quiet-until-useful, voice-and-text assistant concept.
Replace its transport assumptions, mutable shared state, string-based protocols, and Redis-dependent memory.
Build the smallest consented, durable, evidence-producing vertical slice; prove modern Discord voice first;
then earn more natural conversation and stronger agency through explicit benchmarks and authorization gates.
The first commit should establish this direction and its unresolved decisions—not imply that code, tests,
provider compatibility, security, or measured performance already exist.
