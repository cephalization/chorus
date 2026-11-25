import { Context, Layer } from 'effect';

type Talking = { readonly name: string; voicedMs: number };

const make = () => {
  /** sessionId → speakerId → the utterance in progress. */
  const talking = new Map<string, Map<string, Talking>>();
  /** `${sessionId}:${speakerId}` → whether their latest transcribed clip was speech. */
  const lastClip = new Map<string, { t: number; speech: boolean }>();
  const saying = new Map<string, string>();
  const said = new Map<string, Array<{ t: number; text: string }>>();
  const recent = (sessionId: string) =>
    (said.get(sessionId) ?? []).filter((x) => Date.now() - x.t < 15_000);

  return {
    /** Publish an utterance in progress; update `voicedMs` on the handle, then call `end`. */
    begin: (sessionId: string, speakerId: string, name: string) => {
      const handle: Talking = { name, voicedMs: 0 };
      let speakers = talking.get(sessionId);
      if (!speakers) talking.set(sessionId, (speakers = new Map()));
      const onFloor = speakers;
      onFloor.set(speakerId, handle);
      return {
        handle,
        end: () => {
          if (onFloor.get(speakerId) === handle) onFloor.delete(speakerId);
        },
      };
    },
    talking: (sessionId: string): ReadonlyMap<string, Talking> =>
      talking.get(sessionId) ?? new Map(),
    noteClip: (sessionId: string, speakerId: string, speech: boolean) =>
      void lastClip.set(`${sessionId}:${speakerId}`, { t: Date.now(), speech }),
    /**
     * Only speakers whose latest clip was real words hold the floor, so an open mic full of
     * background noise (or echo) never makes the agent wait or yield.
     */
    holdsFloor: (sessionId: string, speakerId: string) => {
      const c = lastClip.get(`${sessionId}:${speakerId}`);
      return !!c && c.speech && Date.now() - c.t < 120_000;
    },
    /** The sentence the agent is saying right now, if any. */
    saying: (sessionId: string) => saying.get(sessionId),
    setSaying: (sessionId: string, text: string | undefined) =>
      void (text === undefined ? saying.delete(sessionId) : saying.set(sessionId, text)),
    noteSaid: (sessionId: string, text: string) =>
      void said.set(sessionId, [...recent(sessionId), { t: Date.now(), text }]),
    /** What the agent said in the last few seconds (for echo detection). */
    recentlySaid: (sessionId: string) =>
      recent(sessionId)
        .map((x) => x.text)
        .join(' '),
    forget: (sessionId: string) => {
      talking.delete(sessionId);
      saying.delete(sessionId);
      said.delete(sessionId);
      for (const key of lastClip.keys()) if (key.startsWith(`${sessionId}:`)) lastClip.delete(key);
    },
  };
};

/** Live, in-memory view of who is talking in each session. Shared by the listener and speaker. */
export class Floor extends Context.Service<Floor, ReturnType<typeof make>>()(
  '@chorus/conversations/Floor',
) {
  static readonly layer = Layer.sync(Floor, make);
}
