import { describe, expect, it } from 'vite-plus/test';
import { makeExecutor, memoryGrants } from '../src/executor.ts';

/**
 * An Executor that answers what the real one does on the routes used: client registration,
 * the token endpoint, whoami, and the MCP endpoint with its required session.
 */
const fakeExecutor = () => {
  const seen: Array<{ url: string; auth?: string; body: string }> = [];
  let issued = 0;
  let valid = '';
  let sessions = 0;
  const json = (body: unknown, init?: { status?: number }, extra?: Record<string, string>) =>
    new Response(JSON.stringify(body), {
      ...init,
      headers: { 'content-type': 'application/json', ...extra },
    });
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    const auth = headers.get('authorization') ?? undefined;
    const body = typeof init?.body === 'string' ? init.body : '';
    seen.push({ url: `${url.origin}${url.pathname}`, body, ...(auth ? { auth } : {}) });
    if (url.pathname === '/api/auth/oauth2/register') return json({ client_id: 'client-1' });
    if (url.pathname === '/api/auth/oauth2/token') {
      valid = `access-${++issued}`;
      return json({ access_token: valid, refresh_token: `refresh-${issued}`, expires_in: 3600 });
    }
    if (url.pathname === '/api/auth/oauth2/revoke') return json({});
    if (url.pathname === '/mcp/whoami') {
      return json({ organization: { name: 'Check' }, mode: 'automatic' });
    }
    if (url.pathname === '/mcp') {
      if (auth !== `Bearer ${valid}`) return new Response('', { status: 401 });
      const message = JSON.parse(body) as { id?: number; method: string; params?: any };
      if (message.method === 'initialize') {
        return json({ jsonrpc: '2.0', id: message.id, result: {} }, undefined, {
          'mcp-session-id': `session-${++sessions}`,
        });
      }
      if (!headers.get('mcp-session-id')) {
        return json({ error: { message: 'Mcp-Session-Id header is required' } }, { status: 400 });
      }
      if (message.method === 'notifications/initialized') return new Response('', { status: 202 });
      return json({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{ type: 'text', text: `ran ${message.params.name}` }],
          isError: message.params.name === 'execute',
        },
      });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;
  return {
    fetcher,
    seen,
    /** Make the access token in use stop working, as when it has expired on Executor's side. */
    expire: () => void (valid = 'none'),
  };
};

const ada = { id: 'ada', name: 'Ada', owner: true };
const bob = { id: 'bob', name: 'Bob', owner: false };

const connected = async () => {
  const fake = fakeExecutor();
  const rows = memoryGrants();
  const executor = makeExecutor({
    url: 'http://executor:4400',
    publicUrl: 'https://chorus.example:4400',
    rows,
    fetch: fake.fetcher,
  });
  const started = await executor.connect(ada, 'https://chorus.example', '');
  if (!('url' in started)) throw new Error(started.error);
  const authorize = new URL(started.url);
  const back = await executor.callback(
    ada,
    new URLSearchParams({ code: 'code-1', state: authorize.searchParams.get('state')! }),
  );
  return { fake, rows, executor, authorize, back };
};

describe('the connection to Executor', () => {
  it('sends the browser to the public address and keeps the tokens it gets back', async () => {
    const { fake, rows, executor, authorize, back } = await connected();
    expect(authorize.origin).toBe('https://chorus.example:4400');
    expect(authorize.searchParams.get('redirect_uri')).toBe(
      'https://chorus.example/api/executor/callback',
    );
    expect(authorize.searchParams.get('resource')).toBe(
      'https://chorus.example:4400/mcp?elicitation_mode=automatic',
    );
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    expect(back).toBe('https://chorus.example/settings?executor=connected');
    // Everything this process asks is asked at the inner address.
    expect(fake.seen.every((request) => request.url.startsWith('http://executor:4400/'))).toBe(
      true,
    );
    expect(await rows.load()).toMatchObject([
      { accountId: 'ada', access: 'access-1', refresh: 'refresh-1', organization: 'Check' },
    ]);
    expect(executor.status(ada)).toMatchObject({
      connected: true,
      organization: 'Check',
      mode: 'automatic',
      people: [{ id: 'ada', name: 'Ada' }],
    });
    // Another account is not connected, and is not told who is.
    const other = executor.status(bob);
    expect(other.connected).toBe(false);
    expect(other.people).toBeUndefined();
  });

  it('only lets the account that started a connection finish it, once', async () => {
    const fake = fakeExecutor();
    const executor = makeExecutor({
      url: 'http://executor:4400',
      publicUrl: 'http://localhost:4400',
      rows: memoryGrants(),
      fetch: fake.fetcher,
    });
    const started = await executor.connect(ada, 'http://localhost:3000', '/chorus');
    const state = new URL((started as { url: string }).url).searchParams.get('state')!;
    const query = new URLSearchParams({ code: 'code-1', state });
    expect(await executor.callback(bob, query)).toBe('/settings?executor=expired');
    expect(await executor.callback(ada, query)).toBe('/settings?executor=expired');
    expect(executor.status(ada).connected).toBe(false);
    expect(executor.status(bob).connected).toBe(false);
    expect(await executor.connect(ada, 'http://localhost:3000', '/x/../y?')).toEqual({
      error: 'not a console path',
    });
  });

  it('calls a tool in a session, and says when the tool reported an error', async () => {
    const { fake, executor } = await connected();
    expect(await executor.call('search', { query: 'issues' }, 'ada')).toEqual({
      ok: true,
      text: 'ran search',
    });
    expect(await executor.call('execute', { code: 'return 1' }, 'ada')).toEqual({
      ok: false,
      text: 'ran execute',
    });
    // One session for both calls.
    const methods = fake.seen
      .filter((request) => request.url.endsWith('/mcp'))
      .map((request) => (JSON.parse(request.body) as { method: string }).method);
    expect(methods).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/call',
      'tools/call',
    ]);
  });

  it('renews a connection whose token stopped working and makes the call again', async () => {
    const { fake, rows, executor } = await connected();
    await executor.call('search', {}, 'ada');
    fake.expire();
    expect(await executor.call('describe', { paths: ['a'] }, 'ada')).toEqual({
      ok: true,
      text: 'ran describe',
    });
    expect(await rows.load()).toMatchObject([{ access: 'access-2', refresh: 'refresh-2' }]);
  });

  it('gives nothing to someone who has not connected, and nothing after a disconnect', async () => {
    const { fake, rows, executor } = await connected();
    const before = fake.seen.length;
    const refused = await executor.call('search', {}, 'bob');
    expect(refused.ok).toBe(false);
    expect(refused.text).toContain('has not connected');
    expect((await executor.call('search', {}, undefined)).ok).toBe(false);
    expect(fake.seen.length).toBe(before);
    await executor.disconnect(ada);
    expect(await rows.load()).toEqual([]);
    expect(fake.seen.at(-1)?.url).toBe('http://executor:4400/api/auth/oauth2/revoke');
    expect((await executor.call('search', {}, 'ada')).ok).toBe(false);
  });
});
