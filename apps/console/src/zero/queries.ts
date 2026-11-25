/**
 * Every read the console makes, by name. The browser runs each one against its local copy for
 * an instant answer; the sync server asks `server/query.ts` what the name means and keeps the
 * result current. Nothing else can be read: a query that is not here does not sync.
 *
 * Each list is capped. The console shows recent activity, not the archive, and a capped query
 * is what keeps a long-running deployment as fast as a fresh one.
 */
import { defineQueries, defineQuery } from '@rocicorp/zero';
import { z } from 'zod';
import { zql } from './schema.ts';

const metric = z.enum([
  'turnClassifier',
  'overlapClassifier',
  'stt',
  'tts',
  'response',
  'agentTurn',
]);

export const queries = defineQueries({
  runtime: defineQuery(() => zql.runtime.where('id', 'runtime').one()),
  counters: defineQuery(() => zql.counter),
  agents: defineQuery(() => zql.agent.orderBy('name', 'asc')),

  sessions: {
    recent: defineQuery(() => zql.session.orderBy('startedAt', 'desc').limit(60)),
    /** The sessions listed as open, the one used most recently first. */
    open: defineQuery(() =>
      zql.session.where('archivedAt', 'IS', null).orderBy('lastActivity', 'desc').limit(100),
    ),
    archived: defineQuery(() =>
      zql.session.where('archivedAt', 'IS NOT', null).orderBy('archivedAt', 'desc').limit(100),
    ),
    live: defineQuery(() => zql.session.where('endedAt', 'IS', null).orderBy('startedAt', 'desc')),
    byId: defineQuery(z.object({ id: z.string() }), ({ args: { id } }) =>
      zql.session.where('id', id).one(),
    ),
  },

  /** The latest lines of one conversation, newest first, each with its classifications. */
  lines: defineQuery(
    z.object({ sessionId: z.string(), limit: z.number().int().min(1).max(50_000) }),
    ({ args: { sessionId, limit } }) =>
      zql.line
        .where('sessionId', sessionId)
        .orderBy('t', 'desc')
        .orderBy('seq', 'desc')
        .limit(limit)
        .related('classifications', (q) => q.orderBy('t', 'asc')),
  ),

  /** One agent's latest turns, newest first, each with its steps in order. */
  turns: defineQuery(
    z.object({ agent: z.string(), limit: z.number().int().min(1).max(200) }),
    ({ args: { agent, limit } }) =>
      zql.turn
        .where('agent', agent)
        .orderBy('startedAt', 'desc')
        .limit(limit)
        .related('entries', (q) => q.orderBy('seq', 'asc')),
  ),

  classifications: {
    recent: defineQuery(
      z.object({
        classifier: z.enum(['turn', 'overlap']).optional(),
        decision: z.string().optional(),
        sessionId: z.string().optional(),
        limit: z.number().int().min(1).max(1000),
      }),
      ({ args: { classifier, decision, sessionId, limit } }) => {
        let q = zql.classification.orderBy('t', 'desc').limit(limit);
        if (classifier) q = q.where('classifier', classifier);
        if (decision) q = q.where('decision', decision);
        if (sessionId) q = q.where('sessionId', sessionId);
        return q;
      },
    ),
  },

  events: defineQuery(
    z.object({ limit: z.number().int().min(1).max(500) }),
    ({ args: { limit } }) => zql.event.orderBy('t', 'desc').orderBy('id', 'desc').limit(limit),
  ),

  measures: defineQuery(
    z.object({ metric, limit: z.number().int().min(1).max(500) }),
    ({ args: { metric, limit } }) =>
      zql.measure.where('metric', metric).orderBy('t', 'desc').limit(limit),
  ),

  samples: defineQuery(
    z.object({ limit: z.number().int().min(1).max(1000) }),
    ({ args: { limit } }) => zql.sample.orderBy('t', 'desc').limit(limit),
  ),
});
