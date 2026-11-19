import { ConfigProvider, Effect, Option, Redacted } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { botConfig } from '../src/config.ts';

const load = (env: Record<string, string>) =>
  Effect.runPromise(
    Effect.result(botConfig).pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnvRecord(env)),
    ),
  );

describe('botConfig', () => {
  it('requires a token', async () => {
    expect((await load({}))._tag).toBe('Failure');
  });

  it('defaults capture/auto-consent off and actions on', async () => {
    const r = await load({ DISCORD_TOKEN: 't', ALLOWED_CHANNEL_IDS: 'a, b,' });
    if (r._tag !== 'Success') throw new Error('expected success');
    const c = r.success;
    expect(Redacted.value(c.token)).toBe('t');
    expect(c.voiceCapture).toBe(false);
    expect(c.autoConsent).toBe(true);
    expect(c.actionsEnabled).toBe(true);
    expect([...c.allowedChannelIds]).toEqual(['a', 'b']);
    expect(Option.isNone(c.port)).toBe(true);
    expect(c.release).toBe('local');
  });

  it('parses flags, port, and release', async () => {
    const r = await load({
      DISCORD_TOKEN: 't',
      ACTIONS_ENABLED: 'false',
      VOICE_CAPTURE: 'on',
      AUTO_CONSENT: 'false',
      PORT: '8080',
      RELEASE: 'abcdef1234',
    });
    if (r._tag !== 'Success') throw new Error('expected success');
    expect(r.success).toMatchObject({
      actionsEnabled: false,
      voiceCapture: true,
      autoConsent: false,
      release: 'abcdef1',
    });
    expect(Option.getOrNull(r.success.port)).toBe(8080);
  });
});
