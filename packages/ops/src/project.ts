/**
 * Turns what the runtime emits into row changes. Pure and synchronous: `apply` folds one event
 * into the rows it touches, `take` hands back everything that changed since the last call. The
 * writer flushes that to Postgres a few times a second, so a token stream costs one row update
 * per flush, not one per token.
 */
import type { ConversationEvent } from '@chorus/conversations';
import type { ActivityEvent } from '@chorus/core';
import type {
  AgentRow,
  EntryRow,
  EventRow,
  ClassificationRow,
  LineRow,
  MeasureRow,
  Metric,
  RuntimeRow,
  SampleRow,
  SessionRow,
  TurnRow,
} from './rows.ts';

export type OpsEvent =
  | { readonly type: 'feed'; readonly conversationId: string; readonly event: ConversationEvent }
  | ActivityEvent
  | {
      readonly type: 'stats';
      readonly t: number;
      readonly sample: Omit<SampleRow, 'id'>;
      /** Host-supplied counters (packets, streams, …). */
      readonly counters: Readonly<Record<string, number>>;
    }
  /** Something under CHORUS_HOME changed. */
  | { readonly type: 'fs'; readonly t: number };

export type Batch = {
  /** Whole rows to insert or replace, by table. */
  readonly upsert: {
    readonly runtime: RuntimeRow[];
    readonly session: SessionRow[];
    readonly agent: AgentRow[];
    readonly turn: TurnRow[];
    readonly entry: EntryRow[];
  };
  /** Rows that are written once and never change. */
  readonly insert: {
    readonly line: LineRow[];
    readonly classification: ClassificationRow[];
    readonly event: EventRow[];
    readonly measure: MeasureRow[];
    readonly sample: SampleRow[];
  };
  /** Amounts to add to the running totals. */
  readonly counters: Record<string, number>;
};

export type ProjectorOptions = {
  /** Distinguishes this process's ids from every earlier run's. */
  readonly boot: string;
  readonly runtime: RuntimeRow;
  /** Totals carried over from earlier runs. */
  readonly agents?: ReadonlyArray<AgentRow>;
};

type LiveSession = {
  readonly row: SessionRow;
  lines: number;
  /** The last few transcribed lines, to match a classification to its line. */
  recent: Array<{ id: string; speaker: string; text: string }>;
  /** When the last human line landed, until the agent starts answering it. */
  pendingSince?: number | undefined;
};

type LiveTurn = { readonly row: TurnRow; readonly entries: EntryRow[] };

export const makeProjector = (options: ProjectorOptions) => {
  let seq = 0;
  const nextId = () => `${options.boot}-${String(++seq).padStart(8, '0')}`;

  const runtime = options.runtime;
  const sessions = new Map<string, LiveSession>();
  const agents = new Map<string, AgentRow>((options.agents ?? []).map((a) => [a.name, { ...a }]));
  const turns = new Map<string, LiveTurn>();

  let runtimeDirty = true;
  const dirtySessions = new Set<LiveSession>();
  const dirtyAgents = new Set<AgentRow>();
  const dirtyTurns = new Set<LiveTurn>();
  const dirtyEntries = new Set<EntryRow>();
  let lines: LineRow[] = [];
  let classifications: ClassificationRow[] = [];
  let events: EventRow[] = [];
  let measures: MeasureRow[] = [];
  let samples: SampleRow[] = [];
  let counters: Record<string, number> = {};

  const count = (key: string, by = 1) => {
    if (by) counters[key] = (counters[key] ?? 0) + by;
  };
  const measure = (t: number, metric: Metric, ms: number, ok = true) =>
    void measures.push({ id: nextId(), t, metric, ms, ok });

  const session = (id: string, t: number): LiveSession => {
    let live = sessions.get(id);
    if (!live) {
      live = {
        row: {
          id,
          host: '',
          roomId: '',
          spaceId: null,
          repo: null,
          previewPort: null,
          startedAt: t,
          endedAt: null,
          endReason: null,
          participants: {},
          utterances: 0,
          said: 0,
          speaking: null,
          speakingAt: null,
          lastActivity: t,
        },
        lines: 0,
        recent: [],
      };
      sessions.set(id, live);
    }
    dirtySessions.add(live);
    return live;
  };

  const line = (
    live: LiveSession,
    t: number,
    kind: LineRow['kind'],
    text: string,
    more: Partial<
      Pick<LineRow, 'speaker' | 'speakerId' | 'voicedMs' | 'interrupted' | 'typed'>
    > = {},
  ) => {
    const row: LineRow = {
      id: `${live.row.id}:${String(++live.lines).padStart(6, '0')}`,
      sessionId: live.row.id,
      seq: live.lines,
      t,
      kind,
      text,
      speaker: more.speaker ?? null,
      speakerId: more.speakerId ?? null,
      voicedMs: more.voicedMs ?? null,
      interrupted: more.interrupted ?? false,
      typed: more.typed ?? false,
    };
    lines.push(row);
    return row;
  };

  const agent = (name: string, t: number): AgentRow => {
    let row = agents.get(name);
    if (!row) {
      row = {
        name,
        status: 'idle',
        turns: 0,
        failed: 0,
        interrupted: 0,
        toolCalls: 0,
        inputTokens: 0,
        outputTokens: 0,
        updatedAt: t,
      };
      agents.set(name, row);
    }
    row.updatedAt = t;
    dirtyAgents.add(row);
    return row;
  };

  const feed = (id: string, e: ConversationEvent) => {
    const live = session(id, e.t);
    const s = live.row;
    s.lastActivity = e.t;
    switch (e.type) {
      case 'session_started':
        s.host = e.host;
        s.roomId = e.roomId;
        s.spaceId = e.spaceId ?? null;
        if (e.resumed) {
          // The same session, open again: it keeps its start time, counts and lines.
          s.endedAt = null;
          s.endReason = null;
          s.participants = {};
          line(live, e.t, 'note', 'Session opened again');
          break;
        }
        s.startedAt = e.t;
        count('sessions');
        break;
      case 'preview':
        s.previewPort = e.port;
        line(
          live,
          e.t,
          'note',
          e.port
            ? `The worker is showing a preview (port ${e.port})`
            : 'The preview was taken away',
        );
        break;
      case 'shown':
        line(live, e.t, 'files', JSON.stringify({ paths: e.paths, caption: e.caption }));
        break;
      case 'repo':
        s.repo = e.repo;
        line(
          live,
          e.t,
          'note',
          e.repo
            ? `${e.by ?? 'Someone'} set the repository to ${e.repo}`
            : `${e.by ?? 'Someone'} removed the repository`,
        );
        break;
      case 'session_ended':
        s.endedAt = e.t;
        s.endReason = e.reason;
        s.speaking = null;
        break;
      case 'participant_joined':
        s.participants = { ...s.participants, [e.participantId]: e.name };
        line(live, e.t, 'note', `${e.name} joined`);
        break;
      case 'participant_left': {
        const { [e.participantId]: _gone, ...rest } = s.participants;
        s.participants = rest;
        line(live, e.t, 'note', `${e.name} left`);
        break;
      }
      case 'utterance': {
        if (!(e.speakerId in s.participants)) {
          s.participants = { ...s.participants, [e.speakerId]: e.speaker };
        }
        s.utterances++;
        live.pendingSince = e.t;
        count('utterances');
        const row = line(live, e.t, 'utterance', e.text, {
          speaker: e.speaker,
          speakerId: e.speakerId,
          voicedMs: e.voicedMs,
          typed: e.typed === true,
        });
        live.recent.push({ id: row.id, speaker: e.speaker, text: e.text });
        if (live.recent.length > 24) live.recent.shift();
        break;
      }
      case 'interrupt':
        s.speaking = null;
        count('interrupt');
        line(live, e.t, 'note', `${e.name} stopped the reply`);
        break;
      case 'said':
        s.said++;
        s.speaking = null;
        count('said');
        if (e.interrupted) count('interrupted');
        line(live, e.t, 'said', e.text, { interrupted: e.interrupted === true });
        break;
    }
  };

  const turnOf = (id: string) => turns.get(id);

  const apply = (event: OpsEvent): void => {
    if (
      event.type !== 'agent_text' &&
      event.type !== 'agent_usage' &&
      event.type !== 'stats' &&
      event.type !== 'fs'
    ) {
      events.push({
        id: nextId(),
        t: event.type === 'feed' ? event.event.t : event.t,
        type: event.type === 'feed' ? event.event.type : event.type,
        sessionId:
          event.type === 'feed'
            ? event.conversationId
            : 'sessionId' in event
              ? event.sessionId
              : null,
        agent: 'agent' in event ? event.agent : null,
        data: event,
      });
    }
    switch (event.type) {
      case 'feed':
        feed(event.conversationId, event.event);
        break;
      case 'classification': {
        const live = sessions.get(event.sessionId);
        const judged = live?.recent.findLast(
          (l) => l.text === event.text && l.speaker === event.speaker,
        );
        classifications.push({
          id: nextId(),
          t: event.t,
          sessionId: event.sessionId,
          lineId: judged?.id ?? null,
          classifier: event.classifier,
          decision: event.decision,
          ms: event.ms,
          speaker: event.speaker,
          text: event.text,
          verdict: { ...event.verdict },
        });
        measure(
          event.t,
          event.classifier === 'turn' ? 'turnClassifier' : 'overlapClassifier',
          event.ms,
        );
        count(`${event.classifier}:${event.decision}`);
        break;
      }
      case 'speaking': {
        const live = sessions.get(event.sessionId);
        if (!live || live.row.endedAt !== null) break;
        if (live.pendingSince !== undefined) {
          measure(event.t, 'response', Math.max(0, event.t - live.pendingSince));
          live.pendingSince = undefined;
        }
        // One reply is several sentences: the text grows as each one starts playing.
        live.row.speaking = live.row.speaking ? `${live.row.speaking} ${event.text}` : event.text;
        live.row.speakingAt = event.t;
        dirtySessions.add(live);
        break;
      }
      case 'speech':
        measure(event.t, event.kind, event.ms, event.ok);
        count(event.kind);
        if (!event.ok) count(`${event.kind}:failed`);
        break;
      case 'noise':
        count('noise');
        count(`noise:${event.reason}`);
        break;
      case 'agent_turn_started': {
        const a = agent(event.agent, event.t);
        a.status = 'thinking';
        a.turns++;
        const live: LiveTurn = {
          row: {
            id: `${options.boot}-${event.turn}`,
            agent: event.agent,
            startedAt: event.t,
            message: event.message,
            endedAt: null,
            outcome: null,
            error: null,
            inputTokens: 0,
            outputTokens: 0,
          },
          entries: [],
        };
        turns.set(event.turn, live);
        dirtyTurns.add(live);
        break;
      }
      case 'agent_text': {
        const live = turnOf(event.turn);
        if (!live) break;
        let last = live.entries.at(-1);
        if (!last || last.kind !== event.kind) {
          last = entry(live, event.t, event.kind, { text: '' });
        }
        last.text += event.delta;
        dirtyEntries.add(last);
        break;
      }
      case 'agent_tool_call': {
        const a = agent(event.agent, event.t);
        a.status = 'tool';
        a.toolCalls++;
        count(`tool:${event.name}`);
        const live = turnOf(event.turn);
        if (live) {
          entry(live, event.t, 'tool', {
            toolId: event.id,
            name: event.name,
            params: event.params ?? null,
          });
        }
        break;
      }
      case 'agent_tool_result': {
        agent(event.agent, event.t).status = 'thinking';
        const found = turnOf(event.turn)?.entries.findLast(
          (e) => e.kind === 'tool' && e.toolId === event.id,
        );
        if (found) {
          found.result = event.result;
          found.failed = event.failed;
          found.ms = event.t - found.t;
          dirtyEntries.add(found);
        }
        break;
      }
      case 'agent_usage': {
        const a = agent(event.agent, event.t);
        a.inputTokens += event.inputTokens;
        a.outputTokens += event.outputTokens;
        count('tokens:in', event.inputTokens);
        count('tokens:out', event.outputTokens);
        const live = turnOf(event.turn);
        if (live) {
          live.row.inputTokens += event.inputTokens;
          live.row.outputTokens += event.outputTokens;
          dirtyTurns.add(live);
        }
        break;
      }
      case 'agent_done': {
        const a = agent(event.agent, event.t);
        a.status = 'idle';
        if (event.outcome === 'failed') a.failed++;
        if (event.outcome === 'interrupted') a.interrupted++;
        measure(event.t, 'agentTurn', event.ms, event.outcome !== 'failed');
        const live = turnOf(event.turn);
        if (live) {
          live.row.endedAt = event.t;
          live.row.outcome = event.outcome;
          live.row.error = event.error ?? null;
          dirtyTurns.add(live);
        }
        break;
      }
      case 'stats':
        samples.push({ id: nextId(), ...event.sample });
        runtime.heartbeatAt = event.t;
        runtime.counters = { ...event.counters };
        runtimeDirty = true;
        break;
      case 'models':
        runtime.model = `speaker ${event.speaker} · worker ${event.worker}`;
        runtimeDirty = true;
        break;
      case 'fs':
        runtime.fsVersion++;
        runtimeDirty = true;
        break;
    }
  };

  const entry = (
    live: LiveTurn,
    t: number,
    kind: EntryRow['kind'],
    more: Partial<Pick<EntryRow, 'text' | 'toolId' | 'name' | 'params'>>,
  ) => {
    const n = live.entries.length + 1;
    const row: EntryRow = {
      id: `${live.row.id}:${String(n).padStart(4, '0')}`,
      turnId: live.row.id,
      seq: n,
      kind,
      t,
      text: more.text ?? null,
      toolId: more.toolId ?? null,
      name: more.name ?? null,
      params: more.params ?? null,
      result: null,
      failed: null,
      ms: null,
    };
    live.entries.push(row);
    dirtyEntries.add(row);
    return row;
  };

  /** Everything that changed since the last call, or nothing. Rows are copies. */
  const take = (): Batch | undefined => {
    const batch: Batch = {
      upsert: {
        runtime: runtimeDirty ? [{ ...runtime }] : [],
        session: [...dirtySessions].map((s) => ({ ...s.row })),
        agent: [...dirtyAgents].map((a) => ({ ...a })),
        turn: [...dirtyTurns].map((t) => ({ ...t.row })),
        entry: [...dirtyEntries].map((e) => ({ ...e })),
      },
      insert: {
        line: lines,
        classification: classifications,
        event: events,
        measure: measures,
        sample: samples,
      },
      counters,
    };
    // Finished sessions and turns need no more memory: their rows are complete.
    for (const live of dirtySessions) if (live.row.endedAt !== null) sessions.delete(live.row.id);
    for (const [key, live] of turns) if (live.row.endedAt !== null) turns.delete(key);
    runtimeDirty = false;
    dirtySessions.clear();
    dirtyAgents.clear();
    dirtyTurns.clear();
    dirtyEntries.clear();
    lines = [];
    classifications = [];
    events = [];
    measures = [];
    samples = [];
    counters = {};
    const empty =
      Object.values(batch.upsert).every((rows) => rows.length === 0) &&
      Object.values(batch.insert).every((rows) => rows.length === 0) &&
      Object.keys(batch.counters).length === 0;
    return empty ? undefined : batch;
  };

  /**
   * Bring back a session this projector no longer holds (it ended, or ended before this
   * process started) from the events of its conversation, so that what happens next continues
   * its counts and line numbers. Nothing is written for the earlier events themselves.
   */
  const restore = (id: string, earlier: ReadonlyArray<ConversationEvent>) => {
    if (sessions.has(id)) return;
    const kept = { lines, measures, counters };
    lines = [];
    measures = [];
    counters = {};
    for (const event of earlier) feed(id, event);
    ({ lines, measures, counters } = kept);
  };

  return {
    apply,
    take,
    restore,
    has: (id: string) => sessions.has(id),
    openSessions: () => [...sessions.keys()],
  };
};

export type Projector = ReturnType<typeof makeProjector>;
