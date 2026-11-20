/**
 * The sync server's question, "what does this named query read?", answered from the same
 * definitions the browser uses. There is no login, so every query is public to whoever can
 * reach the console; the only thing enforced here is that nothing outside `queries` syncs.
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
