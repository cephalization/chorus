# Hosts and conversations

A host is where people talk to the agent: the browser, Discord, or one you write. This page covers the conversation file every host feeds, the two hosts that ship, and how to add another.

## Conversations

Each session gets one append-only file, `conversations/<sessionId>.jsonl`. On Discord a
session id is new on every join; a web session keeps its id when it is opened again. `t` is epoch milliseconds.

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
Safari).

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

The contracts are in [`packages/core/src/index.ts`](../packages/core/src/index.ts).
`packages/host-discord/src/sessions.ts` and `playback.ts` are the reference implementation.
A session id must be unique per connection, and the host owns consent, capture limits, and
teardown. Cancellation is Effect interruption throughout.
