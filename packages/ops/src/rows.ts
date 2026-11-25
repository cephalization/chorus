/**
 * The operations tables, one type per row. The runtime writes them to Postgres; the console
 * reads them through its sync engine. Types only: nothing here runs.
 *
 * Times are epoch milliseconds. Column names in Postgres are the snake_case of these.
 */
import type { ConversationEvent } from '@chorus/conversations';
import type { ActivityEvent } from '@chorus/core';

/** The one row describing the running process. */
export type RuntimeRow = {
  readonly id: 'runtime';
  agent: string;
  release: string;
  model: string | null;
  /** The classifier model, `heuristics`, or `off`. */
  classifier: string;
  sttUrl: string;
  ttsUrl: string;
  home: string;
  node: string;
  pid: number;
  startedAt: number;
  /** Written every couple of seconds while the process is alive. */
  heartbeatAt: number;
  /** Bumped when something under CHORUS_HOME changed. */
  fsVersion: number;
  /** Host-supplied counters (packets, streams, …) since boot. */
  counters: Record<string, number>;
};

export type SessionRow = {
  readonly id: string;
  host: string;
  roomId: string;
  spaceId: string | null;
  /** The GitHub repository the session is about, as `owner/name`. */
  repo: string | null;
  /** The sandbox port a worker is showing to the people in this session, if any. */
  previewPort: number | null;
  startedAt: number;
  endedAt: number | null;
  endReason: string | null;
  /** Participant id to display name, for whoever is in the room now. */
  participants: Record<string, string>;
  utterances: number;
  said: number;
  /** The reply being played right now, as far as it has got. */
  speaking: string | null;
  speakingAt: number | null;
  lastActivity: number;
};

/** One transcript line: a transcribed utterance, something the agent said, or a join/leave note. */
export type LineRow = {
  readonly id: string;
  readonly sessionId: string;
  readonly seq: number;
  readonly t: number;
  /** `files`: an agent showed files; `text` is JSON `{ paths, caption? }`. */
  readonly kind: 'utterance' | 'said' | 'note' | 'files';
  readonly speaker: string | null;
  readonly speakerId: string | null;
  readonly text: string;
  readonly voicedMs: number | null;
  readonly interrupted: boolean;
  /** Typed into the session instead of spoken. */
  readonly typed: boolean;
};

export type ClassificationRow = {
  readonly id: string;
  readonly t: number;
  readonly sessionId: string;
  /** The transcript line this judged, when it could be matched. */
  readonly lineId: string | null;
  readonly classifier: 'turn' | 'overlap';
  readonly decision: string;
  readonly ms: number;
  readonly speaker: string;
  readonly text: string;
  readonly verdict: Record<string, number>;
};

export type AgentRow = {
  readonly name: string;
  status: 'idle' | 'thinking' | 'tool';
  turns: number;
  failed: number;
  interrupted: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  updatedAt: number;
};

/** One turn of one agent. */
export type TurnRow = {
  readonly id: string;
  readonly agent: string;
  readonly startedAt: number;
  readonly message: string;
  endedAt: number | null;
  outcome: 'done' | 'interrupted' | 'failed' | null;
  error: string | null;
  inputTokens: number;
  outputTokens: number;
};

/** One step inside a turn: a stretch of text or reasoning, or a tool call with its result. */
export type EntryRow = {
  readonly id: string;
  readonly turnId: string;
  readonly seq: number;
  readonly kind: 'text' | 'reasoning' | 'tool';
  readonly t: number;
  text: string | null;
  readonly toolId: string | null;
  readonly name: string | null;
  readonly params: unknown;
  result: string | null;
  failed: boolean | null;
  ms: number | null;
};

/** What a timeline row carries: an inbox event or a piece of runtime activity. */
export type TimelineData =
  | { readonly type: 'feed'; readonly conversationId: string; readonly event: ConversationEvent }
  | Exclude<ActivityEvent, { type: 'agent_text' | 'agent_usage' }>;

export type EventRow = {
  readonly id: string;
  readonly t: number;
  readonly type: string;
  readonly sessionId: string | null;
  readonly agent: string | null;
  readonly data: TimelineData;
};

export type Metric =
  | 'turnClassifier'
  | 'overlapClassifier'
  | 'stt'
  | 'tts'
  | 'response'
  | 'agentTurn';

/** One latency measurement. */
export type MeasureRow = {
  readonly id: string;
  readonly t: number;
  readonly metric: Metric;
  readonly ms: number;
  readonly ok: boolean;
};

/** One process sample. Memory in bytes, cpu as a fraction of one core, lag in milliseconds. */
export type SampleRow = {
  readonly id: string;
  readonly t: number;
  readonly rss: number;
  readonly heap: number;
  readonly cpu: number;
  readonly lag: number;
};

/** A running total, kept across restarts. */
export type CounterRow = { readonly key: string; readonly value: number };

export type Rows = {
  runtime: RuntimeRow;
  session: SessionRow;
  line: LineRow;
  classification: ClassificationRow;
  agent: AgentRow;
  turn: TurnRow;
  entry: EntryRow;
  event: EventRow;
  measure: MeasureRow;
  sample: SampleRow;
  counter: CounterRow;
};
