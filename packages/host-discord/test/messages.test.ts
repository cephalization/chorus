import { Option, Redacted } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import type { BotConfigShape } from '../src/config.ts';
import { shouldRoute } from '../src/messages.ts';

const config = (o: Partial<BotConfigShape> = {}): BotConfigShape => ({
  token: Redacted.make('t'),
  allowedGuildIds: new Set(),
  allowedChannelIds: new Set(),
  ownerId: '',
  actionsEnabled: true,
  voiceCapture: false,
  autoConsent: false,
  endSilenceMs: 700,
  port: Option.none(),
  release: 'test',
  ...o,
});

const msg = (o: Record<string, unknown> = {}) => ({
  guild_id: 'g',
  channel_id: 'c',
  type: 0,
  author: { id: 'u', bot: false },
  ...o,
});

describe('shouldRoute', () => {
  it('routes ordinary guild messages and replies', () => {
    expect(shouldRoute(msg(), 'self', config())).toBe(true);
    expect(shouldRoute(msg({ type: 19 }), 'self', config())).toBe(true);
  });
  it('ignores DMs, bots, self, webhooks, and system messages', () => {
    expect(shouldRoute(msg({ guild_id: undefined }), 'self', config())).toBe(false);
    expect(shouldRoute(msg({ author: { id: 'b', bot: true } }), 'self', config())).toBe(false);
    expect(shouldRoute(msg({ author: { id: 'self' } }), 'self', config())).toBe(false);
    expect(shouldRoute(msg({ webhook_id: 'w' }), 'self', config())).toBe(false);
    expect(shouldRoute(msg({ type: 7 }), 'self', config())).toBe(false);
  });
  it('enforces allowlists', () => {
    const c = config({ allowedGuildIds: new Set(['g']), allowedChannelIds: new Set(['other']) });
    expect(shouldRoute(msg(), 'self', c)).toBe(false);
    expect(shouldRoute(msg({ channel_id: 'other' }), 'self', c)).toBe(true);
    expect(
      shouldRoute(msg({ guild_id: 'x' }), 'self', config({ allowedGuildIds: new Set(['g']) })),
    ).toBe(false);
  });
});
