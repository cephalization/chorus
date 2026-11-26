import postgres from 'postgres';
import type { Batch } from './project.ts';
import type { AgentRow } from './rows.ts';
import { jsonColumns, retentionDays, schemaSql } from './schema.ts';

const snake = (name: string) => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const camel = (name: string) => name.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

const KEYS: Readonly<Record<string, string>> = { agent: 'name', counter: 'key' };
/** Postgres takes at most 65535 parameters in one statement. */
const ROWS_PER_STATEMENT = 400;

type Statement = { readonly text: string; readonly values: unknown[] };

/**
 * One multi-row `insert`. `conflict` says what happens to a row that already exists:
 * replace every column, leave it alone, or (for counters) add to it.
 */
export const insertStatement = (
  table: string,
  rows: ReadonlyArray<Record<string, unknown>>,
  conflict: 'replace' | 'ignore' | 'add',
): Statement => {
  const columns = Object.keys(rows[0]!);
  const json = new Set(jsonColumns[table] ?? []);
  const key = KEYS[table] ?? 'id';
  const values: unknown[] = [];
  const tuples = rows.map(
    (row) =>
      `(${columns
        .map((column) => {
          const value = row[column];
          // The driver encodes a jsonb parameter itself; the cast is what tells it the type.
          values.push(value ?? null);
          return json.has(column) ? `$${values.length}::jsonb` : `$${values.length}`;
        })
        .join(', ')})`,
  );
  const action =
    conflict === 'ignore'
      ? 'do nothing'
      : conflict === 'add'
        ? `do update set value = ${table}.value + excluded.value`
        : `do update set ${columns
            .filter((c) => c !== key)
            .map((c) => `${snake(c)} = excluded.${snake(c)}`)
            .join(', ')}`;
  return {
    text: `insert into ${table} (${columns.map(snake).join(', ')}) values ${tuples.join(', ')} on conflict (${snake(key)}) ${action}`,
    values,
  };
};

/** The statements that write one batch, in an order that keeps parents ahead of children. */
export const batchStatements = (batch: Batch): Statement[] => {
  const out: Statement[] = [];
  const add = (
    table: string,
    rows: ReadonlyArray<Record<string, unknown>>,
    conflict: 'replace' | 'ignore' | 'add',
  ) => {
    for (let i = 0; i < rows.length; i += ROWS_PER_STATEMENT) {
      out.push(insertStatement(table, rows.slice(i, i + ROWS_PER_STATEMENT), conflict));
    }
  };
  for (const [table, rows] of Object.entries(batch.upsert)) add(table, rows, 'replace');
  for (const [table, rows] of Object.entries(batch.insert)) add(table, rows, 'ignore');
  for (let i = 0; i < batch.remove.line.length; i += ROWS_PER_STATEMENT) {
    const ids = batch.remove.line.slice(i, i + ROWS_PER_STATEMENT);
    out.push({
      text: `delete from line where id in (${ids.map((_, n) => `$${n + 1}`).join(', ')})`,
      values: ids,
    });
  }
  add(
    'counter',
    Object.entries(batch.counters).map(([key, value]) => ({ key, value })),
    'add',
  );
  return out;
};

export type OpsDb = {
  /** Create or update the tables, and close whatever an earlier run left open. */
  readonly prepare: () => Promise<void>;
  readonly agents: () => Promise<AgentRow[]>;
  readonly knownSessions: () => Promise<Set<string>>;
  readonly write: (batch: Batch) => Promise<void>;
  /** Delete rows older than `days`. */
  readonly prune: (days: number, now: number) => Promise<void>;
  readonly close: () => Promise<void>;
};

export const openDb = (url: string): OpsDb => {
  const sql = postgres(url, { max: 4, onnotice: () => {}, connect_timeout: 10 });
  return {
    prepare: async () => {
      await sql.unsafe(schemaSql);
      // A process that died mid-call never wrote the endings.
      await sql`update session set ended_at = last_activity, end_reason = 'restart', speaking = null where ended_at is null`;
      await sql`update turn set ended_at = started_at, outcome = 'interrupted' where outcome is null`;
      // The first worker is started with the runtime; the others exist only once work needs them.
      await sql`update agent set status = case when name like 'worker-%' then 'stopped' else 'idle' end`;
    },
    agents: async () => {
      const rows = await sql`select * from agent`;
      return rows.map(
        (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [camel(k), v])) as AgentRow,
      );
    },
    knownSessions: async () => {
      const rows = await sql<{ id: string }[]>`select id from session`;
      return new Set(rows.map((row) => row.id));
    },
    write: async (batch) => {
      const statements = batchStatements(batch);
      if (!statements.length) return;
      await sql.begin(async (tx) => {
        for (const s of statements) await tx.unsafe(s.text, s.values as never[]);
      });
    },
    prune: async (days, now) => {
      const keep = retentionDays(days);
      const before = (n: number) => now - n * 86_400_000;
      await sql`delete from sample where t < ${before(keep.sample)}`;
      await sql`delete from measure where t < ${before(keep.measure)}`;
      await sql`delete from event where t < ${before(keep.event)}`;
      await sql`delete from classification where t < ${before(keep.classification)}`;
      await sql`delete from entry where turn_id in (select id from turn where started_at < ${before(keep.turn)})`;
      await sql`delete from turn where started_at < ${before(keep.turn)}`;
      await sql`delete from line where session_id in (select id from session where ended_at < ${before(keep.session)})`;
      await sql`delete from session where ended_at < ${before(keep.session)}`;
    },
    close: () => sql.end({ timeout: 2 }),
  };
};
