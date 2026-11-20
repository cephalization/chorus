import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Activity } from '@teno/core';
import { Effect, Layer } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import {
  Ops,
  OpsStore,
  emptyState,
  listFiles,
  percentile,
  readFileUnder,
  reduce,
} from '../src/index.ts';
import type { Info, OpsEvent } from '../src/state.ts';

const info = { agent: 'Teno' } as Info;
const fold = (events: ReadonlyArray<OpsEvent>) => events.reduce(reduce, emptyState(info, 0));

describe('reduce', () => {
  it('builds a session, attaches the gate to its line, and times the first word', () => {
    const state = fold([
      {
        type: 'feed',
        conversationId: 's',
        event: { type: 'session_started', t: 1, host: 'h', roomId: 'r' },
      },
      {
        type: 'feed',
        conversationId: 's',
        event: {
          type: 'utterance',
          t: 1000,
          speakerId: 'u',
          speaker: 'Sam',
          text: 'hi Teno',
          voicedMs: 400,
        },
      },
      {
        type: 'gate',
        t: 1080,
        sessionId: 's',
        gate: 'turn',
        decision: 'reply',
        ms: 80,
        speaker: 'Sam',
        text: 'hi Teno',
        verdict: { toAgent: 0.9 },
      },
      { type: 'speaking', t: 1700, sessionId: 's', text: 'Hello.' },
      { type: 'feed', conversationId: 's', event: { type: 'said', t: 2500, text: 'Hello.' } },
    ]);
    const s = state.sessions.s!;
    expect(s.host).toBe('h');
    expect(s.participants).toEqual({ u: 'Sam' });
    const line = s.lines[0]!;
    expect(line.kind === 'utterance' && line.gates[0]?.decision).toBe('reply');
    expect(state.latency.response).toEqual([700]);
    expect(state.latency.turnGate).toEqual([80]);
    expect(s.speaking).toBeUndefined();
    expect(state.counts).toMatchObject({ utterances: 1, said: 1, 'turn:reply': 1 });
  });

  it('assembles an agent turn from streamed parts', () => {
    const at = { agent: 'speaker', turn: 't1' };
    const state = fold([
      { type: 'agent_wake', t: 1, ...at, message: 'wake' },
      { type: 'agent_text', t: 2, ...at, kind: 'text', delta: 'think' },
      { type: 'agent_text', t: 3, ...at, kind: 'text', delta: 'ing' },
      { type: 'agent_tool_call', t: 4, ...at, id: 'c', name: 'bash', params: { command: 'ls' } },
      {
        type: 'agent_tool_result',
        t: 9,
        ...at,
        id: 'c',
        name: 'bash',
        result: 'notes',
        failed: false,
      },
      { type: 'agent_usage', t: 10, ...at, inputTokens: 100, outputTokens: 7 },
      { type: 'agent_done', t: 11, ...at, outcome: 'done', ms: 10 },
    ]);
    const agent = state.agents.speaker!;
    expect(agent.status).toBe('idle');
    expect(agent.turns[0]!.entries).toEqual([
      { kind: 'text', text: 'thinking' },
      {
        kind: 'tool',
        id: 'c',
        name: 'bash',
        params: { command: 'ls' },
        t: 4,
        result: 'notes',
        failed: false,
        ms: 5,
      },
    ]);
    expect(agent.inputTokens).toBe(100);
    expect(state.timeline.some((e) => e.type === ('agent_text' as string))).toBe(false);
  });

  it('percentile', () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([5, 1, 3], 0.5)).toBe(3);
  });
});

describe('files', () => {
  it('lists files and refuses paths that leave the root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ops-'));
    const outside = await mkdtemp(join(tmpdir(), 'ops-out-'));
    await mkdir(join(root, 'notes'));
    await writeFile(join(root, 'notes/a.md'), 'hello');
    await writeFile(join(outside, 'secret'), 'no');
    await symlink(join(outside, 'secret'), join(root, 'notes/link'));
    expect((await listFiles(root)).map((f) => f.path)).toEqual(['notes/a.md']);
    expect((await readFileUnder(root, 'notes/a.md'))?.content).toBe('hello');
    expect(await readFileUnder(root, '../' + outside.split('/').pop() + '/secret')).toBeUndefined();
    expect(await readFileUnder(root, 'notes/link')).toBeUndefined();
    expect(await readFileUnder(root, 'notes')).toBeUndefined();
  });
});

describe('Ops.activity', () => {
  it('reaches code built in nested layers', async () => {
    const emits = Layer.unwrap(
      Effect.sync(() =>
        Layer.effectDiscard(
          Effect.map(Activity, (a) =>
            a.emit({ type: 'noise', t: 1, sessionId: 's', reason: 'echo' }),
          ),
        ).pipe(Layer.provide(Layer.empty)),
      ),
    );
    const counts = await Effect.runPromise(
      Effect.map(OpsStore, (ops) => ops.state.counts).pipe(
        Effect.provide(emits.pipe(Layer.provideMerge(Ops.activity))),
      ),
    );
    expect(counts.noise).toBe(1);
  });
});
