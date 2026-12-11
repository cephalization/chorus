/**
 * The operations schema. Every statement is safe to run again, so it is applied on each boot;
 * add columns with `alter table … add column if not exists` below the table they belong to.
 *
 * Times are epoch milliseconds in double precision columns: the console's sync engine maps
 * them to plain numbers.
 */
export const schemaSql = /* sql */ `
create table if not exists runtime (
  id text primary key,
  agent text not null,
  release text not null,
  model text,
  classifier text not null,
  stt_url text not null,
  tts_url text not null,
  home text not null,
  node text not null,
  pid integer not null,
  started_at double precision not null,
  heartbeat_at double precision not null,
  fs_version integer not null default 0,
  counters jsonb not null default '{}'
);

create table if not exists session (
  id text primary key,
  host text not null,
  room_id text not null,
  space_id text,
  started_at double precision not null,
  ended_at double precision,
  end_reason text,
  participants jsonb not null default '{}',
  utterances integer not null default 0,
  said integer not null default 0,
  speaking text,
  speaking_at double precision,
  last_activity double precision not null
);
alter table session add column if not exists repo text;
alter table session add column if not exists preview_port integer;
alter table session add column if not exists checkout_dir text;
alter table session add column if not exists checkout_branch text;
alter table session add column if not exists callers jsonb not null default '{}';
alter table session add column if not exists archived_at double precision;
alter table session add column if not exists work jsonb;
alter table session add column if not exists accounts jsonb not null default '{}';
create index if not exists session_started on session (started_at);

create table if not exists line (
  id text primary key,
  session_id text not null,
  seq integer not null,
  t double precision not null,
  kind text not null,
  speaker text,
  speaker_id text,
  text text not null,
  voiced_ms double precision,
  interrupted boolean not null default false
);
alter table line add column if not exists typed boolean not null default false;
create index if not exists line_session on line (session_id, seq);
create index if not exists line_session_t on line (session_id, t);

create table if not exists classification (
  id text primary key,
  t double precision not null,
  session_id text not null,
  line_id text,
  classifier text not null,
  decision text not null,
  ms double precision not null,
  speaker text not null,
  text text not null,
  verdict jsonb not null
);
create index if not exists classification_t on classification (t);
create index if not exists classification_line on classification (line_id);
create index if not exists classification_session on classification (session_id, t);

create table if not exists agent (
  name text primary key,
  status text not null,
  turns integer not null default 0,
  failed integer not null default 0,
  interrupted integer not null default 0,
  tool_calls integer not null default 0,
  input_tokens double precision not null default 0,
  output_tokens double precision not null default 0,
  updated_at double precision not null
);

create table if not exists turn (
  id text primary key,
  agent text not null,
  started_at double precision not null,
  message text not null,
  ended_at double precision,
  outcome text,
  error text,
  input_tokens double precision not null default 0,
  output_tokens double precision not null default 0
);
create index if not exists turn_agent on turn (agent, started_at);

create table if not exists entry (
  id text primary key,
  turn_id text not null,
  seq integer not null,
  kind text not null,
  t double precision not null,
  text text,
  tool_id text,
  name text,
  params jsonb,
  result text,
  failed boolean,
  ms double precision
);
create index if not exists entry_turn on entry (turn_id, seq);

create table if not exists event (
  id text primary key,
  t double precision not null,
  type text not null,
  session_id text,
  agent text,
  data jsonb not null
);
create index if not exists event_t on event (t);

create table if not exists measure (
  id text primary key,
  t double precision not null,
  metric text not null,
  ms double precision not null,
  ok boolean not null default true
);
create index if not exists measure_metric on measure (metric, t);

create table if not exists sample (
  id text primary key,
  t double precision not null,
  rss double precision not null,
  heap double precision not null,
  cpu double precision not null,
  lag double precision not null
);
create index if not exists sample_t on sample (t);

create table if not exists counter (
  key text primary key,
  value double precision not null default 0
);
`;

/** Columns stored as JSON, per table: the writer has to say so for each value. */
export const jsonColumns: Readonly<Record<string, ReadonlyArray<string>>> = {
  runtime: ['counters'],
  session: ['participants', 'callers', 'work', 'accounts'],
  classification: ['verdict'],
  entry: ['params'],
  event: ['data'],
};

/** How long rows are kept, in days, by table. Sessions, lines and turns go together. */
export const retentionDays = (days: number) => ({
  sample: Math.min(days, 1),
  measure: days,
  event: days,
  classification: days,
  session: days,
  turn: days,
});
