import { mkdirSync } from 'node:fs';
import { Context } from 'effect';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { query, type Options, type Query, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Effort } from './models.ts';

/**
 * An agent's turns on a Claude subscription. Anthropic's supported way to use a subscription
 * from a program is Claude Code itself, driven through the Claude Agent SDK, so this runs one
 * Claude Code process per agent and keeps it open between turns:
 *
 *   - the system prompt is the agent's own, not Claude Code's;
 *   - every built-in tool is switched off (they would run in this process, outside the sandbox)
 *     except web search, which Anthropic runs;
 *   - the agent's tools are served to it from this process over the SDK's in-memory MCP link;
 *   - it reads no settings, memory or project files, and gets none of this process's secrets.
 *
 * Claude Code keeps the conversation and compacts it when it grows, so nothing here trims it.
 * The token comes from `claude setup-token` and is passed as CLAUDE_CODE_OAUTH_TOKEN.
 */
/** What running a tool gave: text, and for a tool that shows the model a picture, the picture. */
export type ToolResult = {
  readonly text: string;
  readonly failed: boolean;
  readonly image?: { readonly mediaType: string; readonly data: string } | undefined;
};

/**
 * A tool's result is a string. One that carries an image is written in this form, and taken
 * apart again before it reaches Claude Code, which receives the image as an image.
 */
const IMAGE = '\u0001chorus-image\u0001';
export const imageResult = (mediaType: string, base64: string, text: string) =>
  `${IMAGE}${mediaType}\u0001${base64}\u0001${text}`;
export const readToolResult = (text: string, failed: boolean): ToolResult => {
  if (!text.startsWith(IMAGE)) return { text, failed };
  const [mediaType = '', data = '', ...rest] = text.slice(IMAGE.length).split('\u0001');
  return { text: rest.join('\u0001'), failed, image: { mediaType, data } };
};

export type ClaudeCodeTool = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
};

/** What a turn reports as it streams, in the same shape as a `LanguageModel` stream part. */
export type ClaudeCodePart =
  | { readonly type: 'text-delta' | 'reasoning-delta'; readonly delta: string }
  | { readonly type: 'tool-params-start'; readonly id: string; readonly name: string }
  | { readonly type: 'tool-params-delta'; readonly id: string; readonly delta: string }
  | { readonly type: 'tool-params-end'; readonly id: string }
  | {
      readonly type: 'tool-call';
      readonly id: string;
      readonly name: string;
      readonly params: unknown;
    }
  | {
      readonly type: 'tool-result';
      readonly id: string;
      readonly name: string;
      readonly result: string;
      readonly isFailure: boolean;
    }
  | {
      readonly type: 'finish';
      readonly usage: {
        readonly inputTokens: { readonly total: number };
        readonly outputTokens: { readonly total: number };
      };
    };

export type ClaudeCodeSessionOptions = {
  readonly model: string;
  readonly system: string;
  readonly token: string;
  readonly webSearch: boolean;
  readonly effort?: Effort | undefined;
  readonly tools: ReadonlyArray<ClaudeCodeTool>;
  /** Run one of `tools`. `toolUseId` is the id the matching `tool-call` part carried. */
  readonly call: (name: string, params: unknown, toolUseId: string) => Promise<ToolResult>;
  readonly log?: (line: string) => void;
  /**
   * Replaces the environment Claude Code is started with. Only for running against this
   * machine's own Claude Code login instead of a token.
   */
  readonly env?: Record<string, string> | undefined;
};

export type ClaudeCodeSession = {
  /** Give the model one message and resolve when it has finished answering it. */
  readonly send: (message: string, onPart: (part: ClaudeCodePart) => void) => Promise<void>;
  /** Stop the turn in progress. Resolves once it has ended; the conversation is kept. */
  readonly interrupt: () => Promise<void>;
  readonly close: () => void;
  /** False once the process has ended: start a new session. */
  readonly alive: () => boolean;
};

const SERVER = 'chorus';
const PREFIX = `mcp__${SERVER}__`;
/** Names as the rest of the runtime knows them. */
const plain = (name: string) =>
  name.startsWith(PREFIX) ? name.slice(PREFIX.length) : name === 'WebSearch' ? 'web_search' : name;

const ERRORS: Record<string, string> = {
  authentication_failed:
    'Claude did not accept the subscription token. Make a new one with `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN.',
  oauth_org_not_allowed: 'This Claude organisation does not allow subscription sign-in here.',
  billing_error: 'The Claude account has a billing problem.',
  rate_limit: 'The Claude subscription has reached its usage limit for now.',
  model_not_found: 'This Claude plan does not offer the chosen model.',
  overloaded: 'Claude is overloaded; try again shortly.',
};

type StreamEvent = {
  readonly type: string;
  readonly index?: number;
  readonly content_block?: { readonly type: string; readonly id?: string; readonly name?: string };
  readonly delta?: {
    readonly type?: string;
    readonly text?: string;
    readonly thinking?: string;
    readonly partial_json?: string;
  };
  readonly message?: { readonly usage?: Usage };
  readonly usage?: Usage;
};
type Usage = {
  readonly input_tokens?: number | null;
  readonly cache_read_input_tokens?: number | null;
  readonly cache_creation_input_tokens?: number | null;
  readonly output_tokens?: number | null;
};
type ResultBlock = {
  readonly type: string;
  readonly tool_use_id?: string;
  readonly is_error?: boolean;
  readonly content?: string | ReadonlyArray<{ readonly type: string; readonly text?: string }>;
};

/** A directory of its own for Claude Code's files: nothing of the deployment's is in it. */
const home = () => {
  const dir = join(tmpdir(), 'chorus-claude-code');
  mkdirSync(join(dir, 'cwd'), { recursive: true });
  return dir;
};

export const openClaudeCodeSession = (options: ClaudeCodeSessionOptions): ClaudeCodeSession => {
  const dir = home();
  let alive = true;
  let turn:
    | {
        readonly onPart: (part: ClaudeCodePart) => void;
        readonly resolve: () => void;
        readonly reject: (error: Error) => void;
        readonly settled: Promise<void>;
      }
    | undefined;
  let failure: string | undefined;

  // Messages for the model, handed over as it asks for them.
  const outbox: string[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  const input = (async function* () {
    for (;;) {
      while (!outbox.length && !closed) await new Promise<void>((r) => (wake = r));
      if (closed) return;
      yield {
        type: 'user' as const,
        message: { role: 'user' as const, content: outbox.shift()! },
        parent_tool_use_id: null,
      };
    }
  })();

  /** Tool calls the model has finished writing and not yet run, oldest first, per tool. */
  const written = new Map<string, string[]>();
  const names = new Map<string, string>();

  const mcp = new McpServer({ name: SERVER, version: '1.0.0' }, { capabilities: { tools: {} } });
  mcp.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: options.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: { type: 'object' as const, ...tool.inputSchema },
    })),
  }));
  mcp.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: params, _meta } = request.params;
    const named = (_meta as Record<string, unknown> | undefined)?.['claudecode/toolUseId'];
    const queued = written.get(name);
    const at = typeof named === 'string' ? (queued?.indexOf(named) ?? -1) : 0;
    const id =
      (at >= 0 ? queued?.splice(at, 1)[0] : undefined) ?? (typeof named === 'string' ? named : '');
    const result = await options
      .call(name, params ?? {}, id)
      .catch((error: unknown): ToolResult => ({
        text: `The tool failed: ${String(error)}`,
        failed: true,
      }));
    return {
      content: [
        { type: 'text' as const, text: result.text },
        ...(result.image
          ? [{ type: 'image' as const, data: result.image.data, mimeType: result.image.mediaType }]
          : []),
      ],
      isError: result.failed,
    };
  });

  const sdkOptions: Options = {
    model: options.model,
    systemPrompt: options.system,
    // The whole built-in tool set, less everything that would act on this machine.
    tools: options.webSearch ? ['WebSearch'] : [],
    allowedTools: [
      ...options.tools.map((tool) => `${PREFIX}${tool.name}`),
      ...(options.webSearch ? ['WebSearch'] : []),
    ],
    permissionMode: 'dontAsk',
    // A shell command may run for ten minutes, and a spoken reply for as long as it takes.
    mcpServers: { [SERVER]: { type: 'sdk', name: SERVER, instance: mcp, timeout: 900_000 } },
    strictMcpConfig: true,
    settingSources: [],
    persistSession: false,
    includePartialMessages: true,
    cwd: join(dir, 'cwd'),
    // Replaces the environment: the model keys, the Discord token and the rest stay here. An
    // API key in particular must not reach Claude Code, which would use it over the subscription.
    env: options.env ?? {
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      HOME: dir,
      CLAUDE_CONFIG_DIR: join(dir, 'config'),
      CLAUDE_CODE_OAUTH_TOKEN: options.token,
      CLAUDE_AGENT_SDK_CLIENT_APP: 'chorus/1.0.0',
      DISABLE_AUTOUPDATER: '1',
    },
    ...(options.effort ? { effort: options.effort } : {}),
    stderr: (line) => options.log?.(line.trimEnd()),
  };

  const running: Query = query({ prompt: input, options: sdkOptions });

  /** The model's tool calls as they are written, by content block. */
  const blocks = new Map<number, { id: string; name: string; json: string }>();
  let usage = { input: 0, output: 0 };

  const onEvent = (event: StreamEvent, emit: (part: ClaudeCodePart) => void) => {
    if (event.type === 'message_start') {
      blocks.clear();
      const u = event.message?.usage;
      usage = {
        input:
          (u?.input_tokens ?? 0) +
          (u?.cache_read_input_tokens ?? 0) +
          (u?.cache_creation_input_tokens ?? 0),
        output: u?.output_tokens ?? 0,
      };
    } else if (event.type === 'content_block_start') {
      const block = event.content_block;
      if (block?.type !== 'tool_use' || !block.id || !block.name) return;
      const name = plain(block.name);
      blocks.set(event.index ?? 0, { id: block.id, name, json: '' });
      emit({ type: 'tool-params-start', id: block.id, name });
    } else if (event.type === 'content_block_delta') {
      const delta = event.delta;
      if (delta?.type === 'text_delta' && delta.text) {
        emit({ type: 'text-delta', delta: delta.text });
      } else if (delta?.type === 'thinking_delta' && delta.thinking) {
        emit({ type: 'reasoning-delta', delta: delta.thinking });
      } else if (delta?.type === 'input_json_delta' && delta.partial_json) {
        const block = blocks.get(event.index ?? 0);
        if (!block) return;
        block.json += delta.partial_json;
        emit({ type: 'tool-params-delta', id: block.id, delta: delta.partial_json });
      }
    } else if (event.type === 'content_block_stop') {
      const block = blocks.get(event.index ?? 0);
      if (!block) return;
      blocks.delete(event.index ?? 0);
      let params: unknown = {};
      try {
        params = JSON.parse(block.json || '{}');
      } catch {
        // Cut off mid-call; the call is not run.
      }
      names.set(block.id, block.name);
      written.set(block.name, [...(written.get(block.name) ?? []), block.id]);
      emit({ type: 'tool-params-end', id: block.id });
      emit({ type: 'tool-call', id: block.id, name: block.name, params });
    } else if (event.type === 'message_delta') {
      usage.output = event.usage?.output_tokens ?? usage.output;
    } else if (event.type === 'message_stop') {
      emit({
        type: 'finish',
        usage: { inputTokens: { total: usage.input }, outputTokens: { total: usage.output } },
      });
    }
  };

  const onMessage = (message: SDKMessage) => {
    const emit = (part: ClaudeCodePart) => turn?.onPart(part);
    if (message.type === 'stream_event') {
      if (message.parent_tool_use_id === null) {
        onEvent(message.event as unknown as StreamEvent, emit);
      }
    } else if (message.type === 'user') {
      const content = (message.message as { content?: unknown }).content;
      if (!Array.isArray(content)) return;
      for (const block of content as ReadonlyArray<ResultBlock>) {
        if (block.type !== 'tool_result' || !block.tool_use_id) continue;
        const text =
          typeof block.content === 'string'
            ? block.content
            : (block.content ?? []).map((part) => part.text ?? '').join('\n');
        emit({
          type: 'tool-result',
          id: block.tool_use_id,
          name: names.get(block.tool_use_id) ?? 'tool',
          result: text,
          isFailure: block.is_error === true,
        });
        names.delete(block.tool_use_id);
      }
    } else if (message.type === 'assistant') {
      if (message.error)
        failure = ERRORS[message.error] ?? `Claude Code reported: ${message.error}`;
    } else if (message.type === 'result') {
      const ended = turn;
      turn = undefined;
      written.clear();
      const said = failure;
      failure = undefined;
      if (!ended) return;
      if (message.subtype === 'success' && !message.is_error) return ended.resolve();
      const detail =
        said ??
        (message.subtype === 'success'
          ? message.result
          : message.errors.join('; ') || message.subtype);
      ended.reject(new Error(detail));
    }
  };

  const end = (reason: string) => {
    alive = false;
    closed = true;
    wake?.();
    const ended = turn;
    turn = undefined;
    ended?.reject(new Error(failure ?? reason));
  };
  void (async () => {
    for await (const message of running) onMessage(message);
  })().then(
    () => end('Claude Code ended'),
    (error: unknown) =>
      end(`Claude Code failed: ${error instanceof Error ? error.message : String(error)}`),
  );

  return {
    alive: () => alive,
    send: (message, onPart) => {
      if (!alive) return Promise.reject(new Error('Claude Code is not running'));
      if (turn) return Promise.reject(new Error('a turn is already in progress'));
      let resolve!: () => void;
      let reject!: (error: Error) => void;
      const done = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      turn = { onPart, resolve, reject, settled: done.catch(() => {}) };
      outbox.push(message);
      wake?.();
      return done;
    },
    interrupt: async () => {
      const current = turn;
      if (!current || !alive) return;
      await running.interrupt().catch(() => {});
      // The turn ends with a result message. One that never comes means the process is stuck.
      const ended = await Promise.race([
        current.settled.then(() => true),
        new Promise<boolean>((r) => setTimeout(() => r(false), 5_000)),
      ]);
      if (!ended) {
        running.close();
        end('Claude Code did not stop when interrupted');
      }
    },
    close: () => {
      if (!alive) return;
      running.close();
      end('closed');
    },
  };
};

/** How Claude Code sessions are opened. A test puts a scripted session here. */
export const ClaudeCode = Context.Reference<{
  readonly open: (options: ClaudeCodeSessionOptions) => ClaudeCodeSession;
}>('@chorus/agent/ClaudeCode', { defaultValue: () => ({ open: openClaudeCodeSession }) });
