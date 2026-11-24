/**
 * The sync server's question, "what does this named query read?", answered from the same
 * definitions the browser uses. Every signed-in person can run every query here; what is
 * enforced is that nothing outside `queries` syncs. The sync connection itself is only opened
 * for a signed-in browser (gateway.ts).
 */
import { mustGetQuery } from '@rocicorp/zero';
import { handleQueryRequest } from '@rocicorp/zero/server';
import { queries } from '../src/zero/queries.ts';
import { schema } from '../src/zero/schema.ts';

export const handleQuery = async (request: Request): Promise<Response> => {
  const result = await handleQueryRequest({
    handler: (name, args) => mustGetQuery(queries, name).fn({ args, ctx: undefined }),
    schema,
    request,
    userID: null,
  });
  return Response.json(result);
};
