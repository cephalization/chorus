/**
 * The console's view of the operations tables (see `@chorus/ops/rows` for what each row means).
 * Postgres names are snake_case; here they are the camelCase the rest of the console uses.
 */
import {
  boolean,
  createBuilder,
  createSchema,
  json,
  number,
  relationships,
  string,
  table,
  type Row,
} from '@rocicorp/zero';
import type {
  AgentRow,
  SessionWork,
  EntryRow,
  ClassificationRow,
  LineRow,
  MeasureRow,
  TurnRow,
} from '@chorus/ops/rows';

const runtime = table('runtime')
  .columns({
    id: string(),
    agent: string(),
    release: string(),
    model: string().optional(),
    classifier: string(),
    sttUrl: string().from('stt_url'),
    ttsUrl: string().from('tts_url'),
    home: string(),
    node: string(),
    pid: number(),
    startedAt: number().from('started_at'),
    heartbeatAt: number().from('heartbeat_at'),
    fsVersion: number().from('fs_version'),
    counters: json<Record<string, number>>(),
  })
  .primaryKey('id');

const session = table('session')
  .columns({
    id: string(),
    host: string(),
    roomId: string().from('room_id'),
    spaceId: string().from('space_id').optional(),
    repo: string().optional(),
    previewPort: number().from('preview_port').optional(),
    checkoutDir: string().from('checkout_dir').optional(),
    checkoutBranch: string().from('checkout_branch').optional(),
    callers: json<Record<string, string>>(),
    accounts: json<Record<string, string>>(),
    archivedAt: number().from('archived_at').optional(),
    work: json<SessionWork>().optional(),
    startedAt: number().from('started_at'),
    endedAt: number().from('ended_at').optional(),
    endReason: string().from('end_reason').optional(),
    participants: json<Record<string, string>>(),
    utterances: number(),
    said: number(),
    speaking: string().optional(),
    speakingAt: number().from('speaking_at').optional(),
    lastActivity: number().from('last_activity'),
  })
  .primaryKey('id');

const line = table('line')
  .columns({
    id: string(),
    sessionId: string().from('session_id'),
    seq: number(),
    t: number(),
    kind: string<LineRow['kind']>(),
    speaker: string().optional(),
    speakerId: string().from('speaker_id').optional(),
    text: string(),
    voicedMs: number().from('voiced_ms').optional(),
    interrupted: boolean(),
    typed: boolean(),
  })
  .primaryKey('id');

const classification = table('classification')
  .columns({
    id: string(),
    t: number(),
    sessionId: string().from('session_id'),
    lineId: string().from('line_id').optional(),
    classifier: string<ClassificationRow['classifier']>(),
    decision: string(),
    ms: number(),
    speaker: string(),
    text: string(),
    verdict: json<Record<string, number>>(),
  })
  .primaryKey('id');

const agent = table('agent')
  .columns({
    name: string(),
    status: string<AgentRow['status']>(),
    turns: number(),
    failed: number(),
    interrupted: number(),
    toolCalls: number().from('tool_calls'),
    inputTokens: number().from('input_tokens'),
    outputTokens: number().from('output_tokens'),
    updatedAt: number().from('updated_at'),
  })
  .primaryKey('name');

const turn = table('turn')
  .columns({
    id: string(),
    agent: string(),
    startedAt: number().from('started_at'),
    message: string(),
    endedAt: number().from('ended_at').optional(),
    outcome: string<NonNullable<TurnRow['outcome']>>().optional(),
    error: string().optional(),
    inputTokens: number().from('input_tokens'),
    outputTokens: number().from('output_tokens'),
  })
  .primaryKey('id');

const entry = table('entry')
  .columns({
    id: string(),
    turnId: string().from('turn_id'),
    seq: number(),
    kind: string<EntryRow['kind']>(),
    t: number(),
    text: string().optional(),
    toolId: string().from('tool_id').optional(),
    name: string().optional(),
    params: json().optional(),
    result: string().optional(),
    failed: boolean().optional(),
    ms: number().optional(),
  })
  .primaryKey('id');

const event = table('event')
  .columns({
    id: string(),
    t: number(),
    type: string(),
    sessionId: string().from('session_id').optional(),
    agent: string().optional(),
    // The row's shape is `TimelineData`; its optional fields are not expressible as a JSON type.
    data: json(),
  })
  .primaryKey('id');

const measure = table('measure')
  .columns({
    id: string(),
    t: number(),
    metric: string<MeasureRow['metric']>(),
    ms: number(),
    ok: boolean(),
  })
  .primaryKey('id');

const sample = table('sample')
  .columns({
    id: string(),
    t: number(),
    rss: number(),
    heap: number(),
    cpu: number(),
    lag: number(),
  })
  .primaryKey('id');

const counter = table('counter').columns({ key: string(), value: number() }).primaryKey('key');

const lineRelationships = relationships(line, ({ many }) => ({
  classifications: many({ sourceField: ['id'], destSchema: classification, destField: ['lineId'] }),
}));

const turnRelationships = relationships(turn, ({ many }) => ({
  entries: many({ sourceField: ['id'], destSchema: entry, destField: ['turnId'] }),
}));

export const schema = createSchema({
  tables: [
    runtime,
    session,
    line,
    classification,
    agent,
    turn,
    entry,
    event,
    measure,
    sample,
    counter,
  ],
  relationships: [lineRelationships, turnRelationships],
});

export type Schema = typeof schema;
export const zql = createBuilder(schema);

export type Runtime = Row<typeof schema.tables.runtime>;
export type Session = Row<typeof schema.tables.session>;
export type Line = Row<typeof schema.tables.line>;
export type Classification = Row<typeof schema.tables.classification>;
export type Agent = Row<typeof schema.tables.agent>;
export type Turn = Row<typeof schema.tables.turn>;
export type Entry = Row<typeof schema.tables.entry>;
export type TimelineEvent = Row<typeof schema.tables.event>;
export type Measure = Row<typeof schema.tables.measure>;
export type Sample = Row<typeof schema.tables.sample>;
export type Counter = Row<typeof schema.tables.counter>;

declare module '@rocicorp/zero' {
  interface DefaultTypes {
    schema: Schema;
  }
}
