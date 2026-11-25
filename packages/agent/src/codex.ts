/**
 * An agent's turns run by Codex, signed in with a ChatGPT plan.
 *
 * OpenAI's supported way to use a ChatGPT plan from a program is Codex: the Codex SDK starts
 * the `codex` CLI, which holds the sign-in (`auth.json` under CODEX_HOME) and refreshes it.
 * This module gives Codex the agent's own instructions and the agent's own tools and switches
 * Codex's built-in tools off, so that what runs is this runtime's agent on that plan:
 *
 *   - the system prompt replaces Codex's instructions (`model_instructions_file`);
 *   - the agent's tools are served to Codex over MCP, from an HTTP endpoint on 127.0.0.1 that
 *     only this session's Codex process holds the token for;
 *   - Codex's shell, patch, browser, image and plugin tools are disabled, its sandbox is
 *     read-only and its working directory is an empty one;
 *   - Codex's own web search is on or off as the model choice says.
 *
 * Codex keeps the conversation as a thread; every turn resumes it. Tool arguments are not
 * streamed by Codex, so a tool call is reported whole, at the moment Codex makes it.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { Codex, type Thread, type ThreadEvent } from '@openai/codex-sdk';
import type { Effort } from '@chorus/core/models';
import { Context } from 'effect';
import type {
  ClaudeCodePart,
  ClaudeCodeSession,
  ClaudeCodeTool,
  ToolResult,
} from './claude-code.ts';

export type CodexSessionOptions = {
  readonly model: string;
  readonly system: string;
  /** CODEX_HOME: the directory holding the ChatGPT sign-in (`auth.json`). */
  readonly home: string;
  readonly webSearch: boolean;
  readonly effort?: Effort | undefined;
  readonly tools: ReadonlyArray<ClaudeCodeTool>;
  /** Run one of `tools`. `toolUseId` is the id the matching `tool-call` part carried. */
  readonly call: (name: string, params: unknown, toolUseId: string) => Promise<ToolResult>;
  readonly log?: (line: string) => void;
};

const SERVER = 'chorus';
const TOKEN_ENV = 'CHORUS_MCP_TOKEN';

/**
 * Codex features that give the model a tool of Codex's own, or load something from outside
 * this runtime. All are switched off: the agent has the tools this runtime gives it.
 */
const DISABLED_FEATURES = [
  'shell_tool',
  'unified_exec',
  'view_image',
  'image_generation',
  'apps',
  'plugins',
  'remote_plugin',
  'browser_use',
  'browser_use_external',
  'computer_use',
  'multi_agent',
  'goals',
  'hooks',
  'skill_search',
  'sleep_tool',
  'tool_suggest',
  'worktrees',
];

const FAILURES: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /not logged in|401|unauthorized|token.*(expired|invalid)|refresh/i,
    'Codex is not signed in with ChatGPT, or the sign-in has expired. Sign in again: docker compose exec chorus codex login --device-auth',
  ],
  [/usage limit|rate limit|429/i, 'The ChatGPT plan has reached its usage limit for now.'],
  [
    /model.*(not (found|supported|available))|unsupported model/i,
    'This ChatGPT plan does not offer the chosen model.',
  ],
];
const explain = (message: string) =>
  FAILURES.find(([pattern]) => pattern.test(message))?.[1] ?? `Codex reported: ${message}`;

/** The `codex` CLI the SDK starts, for commands run by hand (`codex login`). */
export const codexEnvironment = (home: string, extra: Record<string, string> = {}) => ({
  PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
  HOME: join(tmpdir(), 'chorus-codex'),
  CODEX_HOME: home,
  ...extra,
});

export const openCodexSession = (options: CodexSessionOptions): ClaudeCodeSession => {
  const dir = join(tmpdir(), 'chorus-codex');
  const cwd = join(dir, 'cwd');
  mkdirSync(cwd, { recursive: true });
  const instructions = join(dir, `instructions-${randomBytes(6).toString('hex')}.md`);
  writeFileSync(instructions, options.system);
  const token = randomBytes(24).toString('hex');

  let closed = false;
  let turn:
    | { readonly onPart: (part: ClaudeCodePart) => void; readonly abort: AbortController }
    | undefined;
  let calls = 0;

  /** The agent's tools, as one MCP server. A new instance answers each request. */
  const mcp = () => {
    const server = new Server({ name: SERVER, version: '1.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: options.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: { type: 'object' as const, ...tool.inputSchema },
      })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: params = {} } = request.params;
      const id = `codex-${++calls}`;
      const emit = turn?.onPart;
      // Codex does not stream a call's arguments, so they are reported here in one piece, in
      // the order a stream would have: the speaker starts talking from these parts.
      emit?.({ type: 'tool-params-start', id, name });
      emit?.({ type: 'tool-params-delta', id, delta: JSON.stringify(params) });
      emit?.({ type: 'tool-params-end', id });
      emit?.({ type: 'tool-call', id, name, params });
      const result = await options.call(name, params, id).catch((error: unknown): ToolResult => ({
        text: `The tool failed: ${String(error)}`,
        failed: true,
      }));
      emit?.({ type: 'tool-result', id, name, result: result.text, isFailure: result.failed });
      return {
        content: [
          { type: 'text' as const, text: result.text },
          ...(result.image
            ? [
                {
                  type: 'image' as const,
                  data: result.image.data,
                  mimeType: result.image.mediaType,
                },
              ]
            : []),
        ],
        isError: result.failed,
      };
    });
    return server;
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401).end();
    if (req.method !== 'POST') return void res.writeHead(405).end();
    const chunks: Buffer[] = [];
    for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
    const server = mcp();
    const transport = new StreamableHTTPServerTransport({
      // No session to keep between requests: each one is answered by itself, as JSON.
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, JSON.parse(Buffer.concat(chunks).toString('utf8')));
  };
  const http = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      options.log?.(`mcp request failed: ${String(error)}`);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  // A shell command may run for ten minutes, and a spoken reply for as long as it takes.
  http.requestTimeout = 0;
  http.headersTimeout = 0;
  const listening = new Promise<number>((resolve, reject) => {
    http.once('error', reject);
    http.listen(0, '127.0.0.1', () => resolve((http.address() as AddressInfo).port));
  });

  let thread: Thread | undefined;
  const open = async () => {
    if (thread) return thread;
    const port = await listening;
    const codex = new Codex({
      // Replaces the environment: the model keys, the Discord token and the rest stay here.
      env: codexEnvironment(options.home, { [TOKEN_ENV]: token }),
      config: {
        model_instructions_file: instructions,
        approval_policy: 'never',
        // Nothing of the deployment's is read as project instructions.
        project_doc_max_bytes: 0,
        cli_auth_credentials_store: 'file',
        features: Object.fromEntries(DISABLED_FEATURES.map((name) => [name, false])),
        mcp_servers: {
          [SERVER]: {
            url: `http://127.0.0.1:${port}/mcp`,
            bearer_token_env_var: TOKEN_ENV,
            startup_timeout_sec: 20,
            tool_timeout_sec: 900,
          },
        },
      },
    });
    thread = codex.startThread({
      model: options.model,
      sandboxMode: 'read-only',
      approvalPolicy: 'never',
      workingDirectory: cwd,
      skipGitRepoCheck: true,
      networkAccessEnabled: false,
      webSearchMode: options.webSearch ? 'live' : 'disabled',
      ...(options.effort ? { modelReasoningEffort: options.effort } : {}),
    });
    return thread;
  };

  /** What Codex reports besides our own tools, in the shape the agents read. */
  const onEvent = (event: ThreadEvent, emit: (part: ClaudeCodePart) => void) => {
    if (event.type === 'turn.failed') throw new Error(explain(event.error.message));
    // Codex reports a dropped connection it is retrying as an error event; a turn that cannot
    // go on ends with `turn.failed`, or with the process failing.
    if (event.type === 'error') return options.log?.(`codex: ${event.message}`);
    if (event.type === 'turn.completed') {
      return emit({
        type: 'finish',
        usage: {
          inputTokens: { total: event.usage.input_tokens },
          outputTokens: { total: event.usage.output_tokens },
        },
      });
    }
    if (event.type !== 'item.started' && event.type !== 'item.completed') return;
    const { item } = event;
    const done = event.type === 'item.completed';
    if (item.type === 'agent_message' && done) emit({ type: 'text-delta', delta: item.text });
    else if (item.type === 'reasoning' && done) emit({ type: 'reasoning-delta', delta: item.text });
    else if (item.type === 'web_search') {
      emit(
        done
          ? { type: 'tool-result', id: item.id, name: 'web_search', result: '', isFailure: false }
          : { type: 'tool-call', id: item.id, name: 'web_search', params: { query: item.query } },
      );
    } else if (item.type === 'command_execution' || item.type === 'file_change') {
      // Codex's own tools are switched off; one running anyway is worth knowing about.
      options.log?.(`codex used a built-in tool: ${item.type}`);
    } else if (item.type === 'error' && done) options.log?.(`codex: ${item.message}`);
  };

  return {
    alive: () => !closed,
    send: async (message, onPart) => {
      if (closed) throw new Error('the Codex session is closed');
      if (turn) throw new Error('a turn is already in progress');
      const abort = new AbortController();
      turn = { onPart, abort };
      try {
        const { events } = await (await open()).runStreamed(message, { signal: abort.signal });
        for await (const event of events) onEvent(event, onPart);
      } catch (error) {
        // A turn stopped on purpose ends quietly; the conversation is kept.
        if (abort.signal.aborted) return;
        throw error instanceof Error && !error.message.startsWith('Codex')
          ? new Error(explain(error.message))
          : error;
      } finally {
        turn = undefined;
      }
    },
    interrupt: () => {
      turn?.abort.abort();
      return Promise.resolve();
    },
    close: () => {
      if (closed) return;
      closed = true;
      turn?.abort.abort();
      http.close();
      http.closeAllConnections();
    },
  };
};

/** How sessions are opened. A test puts a scripted session here. */
export const CodexSessions = Context.Reference<{
  readonly open: (options: CodexSessionOptions) => ClaudeCodeSession;
}>('@chorus/agent/CodexSessions', { defaultValue: () => ({ open: openCodexSession }) });
