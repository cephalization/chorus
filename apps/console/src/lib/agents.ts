import type { Agent } from '@/zero/schema';

/** What an agent is doing, in words. */
export const STATUS: Record<Agent['status'], string> = {
  idle: 'idle',
  thinking: 'generating',
  tool: 'running a tool',
  stopped: 'stopped',
};

/** Is the agent in the middle of a turn? */
export const atWork = (status: Agent['status']) => status === 'thinking' || status === 'tool';
