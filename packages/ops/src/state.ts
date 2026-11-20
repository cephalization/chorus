/**
 * The operations view of a running deployment, as a plain reducer: the server folds events
 * into it, sends a snapshot to each console when it connects, and then the same events, which
 * the console folds with the same function. No Node or DOM APIs here: it runs in both.
 */
import type { ConversationEvent } from '@teno/conversations';
import type { ActivityEvent } from '@teno/core';

/** One process sample. Memory in bytes, cpu as a fraction of one core, lag in milliseconds. */
export type Sample = {
  readonly t: number;
  readonly rss: number;
  readonly heap: number;
  readonly cpu: number;
  readonly lag: number;
};

export type OpsEvent =
  | { readonly type: 'feed'; readonly conversationId: string; readonly event: ConversationEvent }
  | ActivityEvent
  | {
      readonly type: 'stats';
      readonly t: number;
      readonly sample: Sample;
      /** Host-supplied counters (packets, streams, …). */
      readonly counters: Readonly<Record<string, number>>;
    }
  /** Something under TENO_HOME changed; consoles refetch the tree. */
  | { readonly type: 'fs'; readonly t: number };

export type Info = {
  readonly agent: string;
  readonly release: string;
  readonly model: string | null;
  readonly gates: string;
  readonly sttUrl: string;
  readonly ttsUrl: string;
  readonly home: string;
  readonly node: string;
  readonly pid: number;
};

export type Gate = Extract<ActivityEvent, { type: 'gate' }>;

export type Line =
  | {
      readonly kind: 'utterance';
      readonly t: number;
      readonly speaker: string;
      readonly speakerId: string;
      readonly text: string;
      readonly voicedMs: number;
      gates: Gate[];
    }
  | { readonly kind: 'said'; readonly t: number; readonly text: string; interrupted: boolean }
  | { readonly kind: 'note'; readonly t: number; readonly text: string };

export type Session = {
  readonly id: string;
  host: string;
  roomId: string;
  spaceId?: string | undefined;
  startedAt: number;
  endedAt?: number;
  endReason?: string;
  participants: Record<string, string>;
  lines: Line[];
  utterances: number;
  said: number;
  /** The sentence playing right now, if any. */
  speaking?: string | undefined;
  speakingAt?: number;
  /** When the last human line ended and whether the agent has answered it yet. */
  pendingSince?: number | undefined;
  lastActivity: number;
};

export type Entry =
  | { readonly kind: 'text' | 'reasoning'; text: string }
  | {
      readonly kind: 'tool';
      readonly id: string;
      readonly name: string;
      readonly params: unknown;
      readonly t: number;
      result?: string;
      failed?: boolean;
      ms?: number;
    };

export type Turn = {
  readonly id: string;
  readonly startedAt: number;
  readonly message: string;
  entries: Entry[];
  endedAt?: number;
  outcome?: 'done' | 'interrupted' | 'failed';
  error?: string | undefined;
  inputTokens: number;
  outputTokens: number;
};

export type AgentState = {
  readonly name: string;
  status: 'idle' | 'thinking' | 'tool';
  turns: Turn[];
  wakes: number;
  failed: number;
  interrupted: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
};

/** Events worth a row in the activity timeline (no token deltas, no samples). */
export type TimelineEvent = Exclude<OpsEvent, { type: 'agent_text' | 'stats' | 'fs' }>;

export type OpsState = {
  startedAt: number;
  info: Info;
  sessions: Record<string, Session>;
  agents: Record<string, AgentState>;
  timeline: TimelineEvent[];
  gates: Gate[];
  counts: Record<string, number>;
  /** Recent latencies in milliseconds, newest last. */
  latency: Record<'turnGate' | 'overlapGate' | 'stt' | 'tts' | 'response' | 'agentTurn', number[]>;
  samples: Sample[];
  hostCounters: Record<string, number>;
  /** Bumped when files changed. */
  fsVersion: number;
};

const LIMITS = { timeline: 400, gates: 300, lines: 300, turns: 40, latency: 240, samples: 240 };
const ENDED_SESSIONS = 30;

export const emptyState = (info: Info, startedAt: number): OpsState => ({
  startedAt,
  info,
  sessions: {},
  agents: {},
  timeline: [],
  gates: [],
  counts: {},
  latency: { turnGate: [], overlapGate: [], stt: [], tts: [], response: [], agentTurn: [] },
  samples: [],
  hostCounters: {},
  fsVersion: 0,
});

const push = <A>(list: A[], item: A, max: number) => {
  list.push(item);
  if (list.length > max) list.splice(0, list.length - max);
};

const count = (state: OpsState, key: string, by = 1) => {
  state.counts[key] = (state.counts[key] ?? 0) + by;
};

const session = (state: OpsState, id: string, t: number): Session =>
  (state.sessions[id] ??= {
    id,
    host: '',
    roomId: '',
    startedAt: t,
    participants: {},
    lines: [],
    utterances: 0,
    said: 0,
    lastActivity: t,
  });

const agent = (state: OpsState, name: string): AgentState =>
  (state.agents[name] ??= {
    name,
    status: 'idle',
    turns: [],
    wakes: 0,
    failed: 0,
    interrupted: 0,
    toolCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
  });

const turnOf = (a: AgentState, id: string) => a.turns.findLast((t) => t.id === id);

const feed = (state: OpsState, id: string, e: ConversationEvent) => {
  const s = session(state, id, e.t);
  s.lastActivity = e.t;
  switch (e.type) {
    case 'session_started':
      s.host = e.host;
      s.roomId = e.roomId;
      s.spaceId = e.spaceId;
      s.startedAt = e.t;
      count(state, 'sessions');
      break;
    case 'session_ended': {
      s.endedAt = e.t;
      s.endReason = e.reason;
      s.speaking = undefined;
      const ended = Object.values(state.sessions)
        .filter((x) => x.endedAt !== undefined)
        .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
      for (const old of ended.slice(ENDED_SESSIONS)) delete state.sessions[old.id];
      break;
    }
    case 'participant_joined':
      s.participants[e.participantId] = e.name;
      push(s.lines, { kind: 'note', t: e.t, text: `${e.name} joined` }, LIMITS.lines);
      break;
    case 'participant_left':
      delete s.participants[e.participantId];
      push(s.lines, { kind: 'note', t: e.t, text: `${e.name} left` }, LIMITS.lines);
      break;
    case 'utterance':
      s.participants[e.speakerId] ??= e.speaker;
      s.utterances++;
      s.pendingSince = e.t;
      count(state, 'utterances');
      push(
        s.lines,
        {
          kind: 'utterance',
          t: e.t,
          speaker: e.speaker,
          speakerId: e.speakerId,
          text: e.text,
          voicedMs: e.voicedMs,
          gates: [],
        },
        LIMITS.lines,
      );
      break;
    case 'said':
      s.said++;
      s.speaking = undefined;
      count(state, 'said');
      if (e.interrupted) count(state, 'interrupted');
      push(
        s.lines,
        { kind: 'said', t: e.t, text: e.text, interrupted: e.interrupted === true },
        LIMITS.lines,
      );
      break;
  }
};

/** Fold one event into the state, in place. */
export const reduce = (state: OpsState, event: OpsEvent): OpsState => {
  if (event.type !== 'agent_text' && event.type !== 'stats' && event.type !== 'fs') {
    push(state.timeline, event, LIMITS.timeline);
  }
  switch (event.type) {
    case 'feed':
      feed(state, event.conversationId, event.event);
      break;
    case 'gate': {
      push(state.gates, event, LIMITS.gates);
      push(
        state.latency[event.gate === 'turn' ? 'turnGate' : 'overlapGate'],
        event.ms,
        LIMITS.latency,
      );
      count(state, `${event.gate}:${event.decision}`);
      const line = state.sessions[event.sessionId]?.lines.findLast(
        (l) => l.kind === 'utterance' && l.text === event.text && l.speaker === event.speaker,
      );
      if (line?.kind === 'utterance') line.gates.push(event);
      break;
    }
    case 'speaking': {
      const s = session(state, event.sessionId, event.t);
      if (s.pendingSince !== undefined) {
        push(state.latency.response, Math.max(0, event.t - s.pendingSince), LIMITS.latency);
        s.pendingSince = undefined;
      }
      s.speaking = event.text;
      s.speakingAt = event.t;
      break;
    }
    case 'speech':
      push(state.latency[event.kind], event.ms, LIMITS.latency);
      count(state, event.kind);
      if (!event.ok) count(state, `${event.kind}:failed`);
      break;
    case 'noise':
      count(state, 'noise');
      count(state, `noise:${event.reason}`);
      break;
    case 'agent_wake': {
      const a = agent(state, event.agent);
      a.status = 'thinking';
      a.wakes++;
      push(
        a.turns,
        {
          id: event.turn,
          startedAt: event.t,
          message: event.message,
          entries: [],
          inputTokens: 0,
          outputTokens: 0,
        },
        LIMITS.turns,
      );
      break;
    }
    case 'agent_text': {
      const turn = turnOf(agent(state, event.agent), event.turn);
      if (!turn) break;
      const last = turn.entries.at(-1);
      if (last && last.kind === event.kind) last.text += event.delta;
      else turn.entries.push({ kind: event.kind, text: event.delta });
      break;
    }
    case 'agent_tool_call': {
      const a = agent(state, event.agent);
      a.status = 'tool';
      a.toolCalls++;
      count(state, `tool:${event.name}`);
      turnOf(a, event.turn)?.entries.push({
        kind: 'tool',
        id: event.id,
        name: event.name,
        params: event.params,
        t: event.t,
      });
      break;
    }
    case 'agent_tool_result': {
      const a = agent(state, event.agent);
      a.status = 'thinking';
      const entry = turnOf(a, event.turn)?.entries.findLast(
        (e) => e.kind === 'tool' && e.id === event.id,
      );
      if (entry?.kind === 'tool') {
        entry.result = event.result;
        entry.failed = event.failed;
        entry.ms = event.t - entry.t;
      }
      break;
    }
    case 'agent_usage': {
      const a = agent(state, event.agent);
      a.inputTokens += event.inputTokens;
      a.outputTokens += event.outputTokens;
      count(state, 'tokens:in', event.inputTokens);
      count(state, 'tokens:out', event.outputTokens);
      const turn = turnOf(a, event.turn);
      if (turn) {
        turn.inputTokens += event.inputTokens;
        turn.outputTokens += event.outputTokens;
      }
      break;
    }
    case 'agent_done': {
      const a = agent(state, event.agent);
      a.status = 'idle';
      if (event.outcome === 'failed') a.failed++;
      if (event.outcome === 'interrupted') a.interrupted++;
      push(state.latency.agentTurn, event.ms, LIMITS.latency);
      const turn = turnOf(a, event.turn);
      if (turn) {
        turn.endedAt = event.t;
        turn.outcome = event.outcome;
        turn.error = event.error;
      }
      break;
    }
    case 'stats':
      push(state.samples, event.sample, LIMITS.samples);
      state.hostCounters = { ...event.counters };
      break;
    case 'fs':
      state.fsVersion++;
      break;
  }
  return state;
};

/** The p-th percentile (0..1) of a list, or null when it is empty. */
export const percentile = (values: ReadonlyArray<number>, p: number): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
};
