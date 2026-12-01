import { describe, expect, it } from 'vite-plus/test';
import { batchStatements, insertStatement, makeProjector, type RuntimeRow } from '../src/index.ts';

const runtime = (): RuntimeRow => ({
  id: 'runtime',
  agent: 'Coral',
  release: 'test',
  model: 'm',
  classifier: 'heuristics',
  sttUrl: 's',
  ttsUrl: 't',
  home: '/data',
  node: 'v26',
  pid: 1,
  startedAt: 0,
  heartbeatAt: 0,
  fsVersion: 0,
  counters: {},
});

const projector = () => makeProjector({ boot: 'b', runtime: runtime() });
const at = (t: number) => ({ t, agent: 'speaker', turn: 'speaker-1' });

describe('projector', () => {
  it("keeps the checkout a session's worker is using, and notes it and edits made in it", () => {
    const p = projector();
    p.take();
    const feed = (event: object) =>
      p.apply({ type: 'feed', conversationId: 's1', event } as Parameters<typeof p.apply>[0]);
    feed({ type: 'session_started', t: 1, host: 'web', roomId: 'Fix the login' });
    feed({ type: 'checkout', t: 2, dir: '/data/work/repos/app', branch: 'fix-login' });
    feed({ type: 'edited', t: 3, path: 'src/login.ts', by: 'Sam' });
    const batch = p.take()!;
    expect(batch.upsert.session![0]).toMatchObject({
      checkoutDir: '/data/work/repos/app',
      checkoutBranch: 'fix-login',
    });
    expect(batch.upsert.line!.map((l) => l.text)).toEqual([
      'The worker is working in /work/repos/app on branch fix-login',
      'Sam edited src/login.ts in the console',
    ]);
  });

  it('draws the images sent with a line under it, and names a session by its latest title', () => {
    const p = projector();
    p.take();
    const feed = (event: object) =>
      p.apply({ type: 'feed', conversationId: 's1', event } as Parameters<typeof p.apply>[0]);
    feed({ type: 'session_started', t: 1, host: 'web', roomId: 'So um could you look at…' });
    feed({
      type: 'utterance',
      t: 2,
      speakerId: 'u1',
      speaker: 'Sam',
      text: 'this button is cut off',
      voicedMs: 0,
      typed: true,
      attachments: ['/files/s1/a.png', '/files/s1/b.png'],
    });
    feed({ type: 'session_titled', t: 3, title: 'Fix the cut-off button' });
    const batch = p.take()!;
    expect(batch.upsert.session![0]).toMatchObject({ roomId: 'Fix the cut-off button' });
    expect(batch.upsert.line!.map((l) => [l.kind, l.speaker, l.text])).toEqual([
      ['utterance', 'Sam', 'this button is cut off'],
      ['files', 'Sam', JSON.stringify({ paths: ['/files/s1/a.png', '/files/s1/b.png'] })],
    ]);
  });

  it('records a conversation as a session, its lines, and the classification of each line', () => {
    const p = projector();
    p.take();
    const feed = (
      event: Parameters<typeof p.apply>[0] extends infer E
        ? E extends { type: 'feed'; event: infer F }
          ? F
          : never
        : never,
    ) => p.apply({ type: 'feed', conversationId: 's1', event });
    feed({ type: 'session_started', t: 1, host: 'discord', roomId: 'room' });
    feed({ type: 'participant_joined', t: 2, participantId: 'u1', name: 'Sam' });
    feed({
      type: 'utterance',
      t: 3,
      speakerId: 'u1',
      speaker: 'Sam',
      text: 'Hello?',
      voicedMs: 400,
    });
    p.apply({
      type: 'classification',
      t: 4,
      sessionId: 's1',
      classifier: 'turn',
      decision: 'reply',
      ms: 90,
      speaker: 'Sam',
      text: 'Hello?',
      verdict: { toAgent: 0.9 },
    });
    p.apply({ type: 'speaking', t: 10, sessionId: 's1', text: 'Hi.' });
    const live = p.take()!;
    expect(live.upsert.session).toMatchObject([
      { id: 's1', host: 'discord', roomId: 'room', utterances: 1, speaking: 'Hi.', endedAt: null },
    ]);
    expect(live.upsert.session[0]!.participants).toEqual({ u1: 'Sam' });
    expect(live.upsert.line.map((l) => [l.seq, l.kind, l.text])).toEqual([
      [1, 'note', 'Sam joined'],
      [2, 'utterance', 'Hello?'],
    ]);
    expect(live.insert.classification).toMatchObject([
      { lineId: live.upsert.line[1]!.id, decision: 'reply' },
    ]);
    // The reply started 7 ms after the line it answers.
    expect(live.insert.measure.map((m) => [m.metric, m.ms])).toEqual([
      ['turnClassifier', 90],
      ['response', 7],
    ]);
    expect(live.counters).toEqual({ sessions: 1, utterances: 1, 'turn:reply': 1 });

    feed({ type: 'said', t: 11, text: 'Hi.', interrupted: true });
    feed({ type: 'session_ended', t: 12, reason: 'left' });
    const ended = p.take()!;
    expect(ended.upsert.session).toMatchObject([
      { said: 1, speaking: null, endedAt: 12, endReason: 'left' },
    ]);
    expect(ended.upsert.line).toMatchObject([{ seq: 3, kind: 'said', interrupted: true }]);
    expect(ended.counters).toEqual({ said: 1, interrupted: 1 });
    // A finished session leaves memory; nothing is pending.
    expect(p.openSessions()).toEqual([]);
    expect(p.take()).toBeUndefined();
  });

  it('writes a streamed turn as one row per step, however many tokens arrive', () => {
    const p = projector();
    p.take();
    p.apply({ type: 'agent_turn_started', ...at(1), message: 'Sam said hi' });
    for (const delta of ['Let ', 'me ', 'look.']) {
      p.apply({ type: 'agent_text', ...at(2), kind: 'text', delta });
    }
    p.apply({
      type: 'agent_tool_call',
      ...at(3),
      id: 'c1',
      name: 'bash',
      params: { command: 'ls' },
    });
    const first = p.take()!;
    expect(first.upsert.turn).toMatchObject([{ id: 'b-speaker-1', outcome: null }]);
    expect(first.upsert.entry.map((e) => [e.seq, e.kind, e.text, e.name])).toEqual([
      [1, 'text', 'Let me look.', null],
      [2, 'tool', null, 'bash'],
    ]);
    expect(first.upsert.agent).toMatchObject([{ name: 'speaker', status: 'tool', turns: 1 }]);
    // Token deltas are not timeline events.
    expect(first.insert.event.map((e) => e.type)).toEqual([
      'agent_turn_started',
      'agent_tool_call',
    ]);

    p.apply({
      type: 'agent_tool_result',
      ...at(8),
      id: 'c1',
      name: 'bash',
      result: 'a',
      failed: false,
    });
    p.apply({ type: 'agent_usage', ...at(9), inputTokens: 100, outputTokens: 7 });
    p.apply({ type: 'agent_done', ...at(9), outcome: 'done', ms: 8 });
    const second = p.take()!;
    // Only the step that changed is written again.
    expect(second.upsert.entry).toMatchObject([{ seq: 2, result: 'a', failed: false, ms: 5 }]);
    expect(second.upsert.turn).toMatchObject([
      { outcome: 'done', endedAt: 9, inputTokens: 100, outputTokens: 7 },
    ]);
    expect(second.upsert.agent).toMatchObject([{ status: 'idle', inputTokens: 100 }]);
  });

  it('carries agent totals over from earlier runs', () => {
    const p = makeProjector({
      boot: 'b2',
      runtime: runtime(),
      agents: [
        {
          name: 'speaker',
          status: 'idle',
          turns: 40,
          failed: 1,
          interrupted: 2,
          toolCalls: 9,
          inputTokens: 1000,
          outputTokens: 50,
          updatedAt: 0,
        },
      ],
    });
    p.apply({ type: 'agent_turn_started', ...at(1), message: 'again' });
    expect(p.take()!.upsert.agent).toMatchObject([{ turns: 41, toolCalls: 9 }]);
  });
});

describe('statements', () => {
  it('maps columns to snake_case, marks JSON columns, and replaces on conflict', () => {
    const s = insertStatement(
      'classification',
      [{ id: 'g1', lineId: null, verdict: { toAgent: 1 } }],
      'replace',
    );
    expect(s.text).toBe(
      'insert into classification (id, line_id, verdict) values ($1, $2, $3::jsonb) on conflict (id) do update set line_id = excluded.line_id, verdict = excluded.verdict',
    );
    expect(s.values).toEqual(['g1', null, { toAgent: 1 }]);
  });

  it('adds to counters and never rewrites rows that are written once', () => {
    const p = projector();
    p.apply({ type: 'noise', t: 1, sessionId: 's1', reason: 'filler' });
    const texts = batchStatements(p.take()!).map((s) => s.text);
    expect(texts.find((t) => t.startsWith('insert into counter'))).toMatch(
      /on conflict \(key\) do update set value = counter.value \+ excluded.value$/,
    );
    expect(texts.find((t) => t.startsWith('insert into event'))).toMatch(/do nothing$/);
  });

  it('continues an earlier session that is opened again, from the events of its conversation', () => {
    const earlier = [
      { type: 'session_started', t: 1, host: 'web', roomId: 'Lounge' },
      { type: 'participant_joined', t: 2, participantId: 'u1', name: 'Sam' },
      { type: 'utterance', t: 3, speakerId: 'u1', speaker: 'Sam', text: 'hello', voicedMs: 0 },
      { type: 'said', t: 4, text: 'Hi Sam.' },
      { type: 'participant_left', t: 5, participantId: 'u1', name: 'Sam' },
      { type: 'session_ended', t: 6, reason: 'left' },
    ] as const;
    // A projector in a later process: it has never held this session.
    const p = projector();
    p.take();
    p.restore('s1', earlier);
    p.apply({
      type: 'feed',
      conversationId: 's1',
      event: { type: 'session_started', t: 10, host: 'web', roomId: 'Lounge', resumed: true },
    });
    p.apply({
      type: 'feed',
      conversationId: 's1',
      event: {
        type: 'utterance',
        t: 11,
        speakerId: 'u1',
        speaker: 'Sam',
        text: 'back',
        voicedMs: 0,
      },
    });
    const batch = p.take()!;
    expect(batch.upsert.session[0]).toMatchObject({
      id: 's1',
      startedAt: 1,
      endedAt: null,
      endReason: null,
      utterances: 2,
      said: 1,
    });
    // Only what happened after it was opened again is written, numbered after the earlier lines.
    expect(batch.upsert.line.map((l) => [l.seq, l.kind, l.text])).toEqual([
      [5, 'note', 'Session opened again'],
      [6, 'utterance', 'back'],
    ]);
    expect(batch.counters).toEqual({ utterances: 1 });
  });

  it('keeps the repository a session is about, including one set after it ended', () => {
    const p = projector();
    p.take();
    const feed = (event: Parameters<typeof p.restore>[1][number]) =>
      p.apply({ type: 'feed', conversationId: 's1', event });
    feed({ type: 'session_started', t: 1, host: 'web', roomId: 'Lounge' });
    feed({ type: 'repo', t: 2, repo: 'acme/widgets', by: 'Sam' });
    feed({ type: 'session_ended', t: 3, reason: 'left' });
    const first = p.take()!;
    expect(first.upsert.session[0]).toMatchObject({ id: 's1', repo: 'acme/widgets', endedAt: 3 });
    expect(first.upsert.line.map((l) => l.text)).toEqual([
      'Sam set the repository to acme/widgets',
    ]);

    // The session is no longer held. Its events bring it back, and the change lands on its row.
    expect(p.has('s1')).toBe(false);
    p.restore('s1', [
      { type: 'session_started', t: 1, host: 'web', roomId: 'Lounge' },
      { type: 'repo', t: 2, repo: 'acme/widgets', by: 'Sam' },
      { type: 'session_ended', t: 3, reason: 'left' },
    ]);
    feed({ type: 'repo', t: 9, repo: 'acme/gadgets' });
    const later = p.take()!;
    expect(later.upsert.session[0]).toMatchObject({
      id: 's1',
      host: 'web',
      roomId: 'Lounge',
      repo: 'acme/gadgets',
      startedAt: 1,
      endedAt: 3,
    });
  });
});
