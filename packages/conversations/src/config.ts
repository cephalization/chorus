import { Config } from 'effect';

/** Tuning for hearing and speaking in a live room. Every default was tuned in real calls. */
export const conversationConfig = Config.all({
  /** Voiced audio (excluding silence frames) below this is never transcribed: coughs, clicks. */
  minSpeechMs: Config.Int('VOICE_MIN_SPEECH_MS').pipe(Config.withDefault(600)),
  /** A lone filler word ("okay", "yeah") from a clip shorter than this is noise. */
  fillerMaxMs: Config.Int('VOICE_FILLER_MAX_MS').pipe(Config.withDefault(1_200)),
  /** Audio past this point in one utterance is not transcribed. */
  maxSpeechMs: Config.Int('VOICE_MAX_SPEECH_MS').pipe(Config.withDefault(30_000)),
  /** Drop a line when this fraction of its words repeat what the agent just said (echo). */
  echoRatio: Config.Number('VOICE_ECHO_RATIO').pipe(Config.withDefault(0.6)),
  /**
   * Continuous sound over the agent this long stops it before transcription (0 = off). Off by
   * default: background noise and echo of the agent's own voice also count as sound.
   */
  hardBargeInMs: Config.Int('VOICE_HARD_BARGE_IN_MS').pipe(Config.withDefault(0)),
  /**
   * Floor check: before its first word, the agent waits while anyone is talking, and drops what
   * it was about to say once someone has talked this long. 0 = off.
   */
  yieldMs: Config.Int('VOICE_YIELD_MS').pipe(Config.withDefault(1_200)),
  /** Longest the agent holds ready speech waiting for a gap before speaking anyway. */
  floorWaitMs: Config.Int('VOICE_FLOOR_WAIT_MS').pipe(Config.withDefault(6_000)),
  /**
   * Longest that speech nobody asked for just now (a worker's result, its progress) waits for
   * people to stop talking. It is not dropped when someone talks; past this it is.
   */
  newsWaitMs: Config.Int('VOICE_NEWS_WAIT_MS').pipe(Config.withDefault(45_000)),
});
export type ConversationConfig = Config.Success<typeof conversationConfig>;
