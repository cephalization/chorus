import { DiscordREST } from 'dfx';
import { DiscordGateway } from 'dfx/gateway';
import { Context, Effect, Layer } from 'effect';
import { expect, it } from 'vite-plus/test';
import { GuildState, type VoiceArrival, type VoiceDeparture } from '../src/guild-state.ts';

it('knows occupancy only after a complete guild snapshot, and invalidates it on reset/loss', async () => {
  const handlers = new Map<string, (data: unknown) => Effect.Effect<void>>();
  const gateway = Layer.succeed(DiscordGateway, {
    handleDispatch: (event: string, handler: (data: unknown) => Effect.Effect<void>) =>
      Effect.sync(() => {
        handlers.set(event, handler);
      }).pipe(Effect.andThen(Effect.never)),
  } as unknown as Context.Service.Shape<typeof DiscordGateway>);
  const layer = GuildState.layer.pipe(
    Layer.provide([gateway, Layer.succeed(DiscordREST, {} as DiscordREST['Service'])]),
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      const state = yield* GuildState;
      const departures: VoiceDeparture[] = [];
      const off = state.onVoiceDeparture((event) => departures.push(event));
      while (handlers.size < 4) yield* Effect.yieldNow;
      const send = (event: string, data: unknown) => handlers.get(event)!(data);
      expect(state.occupancy('g', 'c')).toBeNull();
      yield* send('READY', { user: { id: 'self' } });
      yield* send('VOICE_STATE_UPDATE', { guild_id: 'g', user_id: 'self', channel_id: 'c' });
      yield* send('VOICE_STATE_UPDATE', { guild_id: 'g', user_id: 'human', channel_id: 'c' });
      expect(state.occupancy('g', 'c')).toBeNull();
      yield* send('GUILD_CREATE', { id: 'g', members: [] });
      expect(state.occupancy('g', 'c')).toBeNull();
      const snapshot = {
        id: 'g',
        voice_states: [
          { user_id: 'self', channel_id: 'c' },
          { user_id: 'human', channel_id: 'c' },
        ],
      };
      yield* send('GUILD_CREATE', snapshot);
      expect(state.occupancy('g', 'c')).toBe(2);
      expect(state.occupancy('g', 'empty')).toBe(0);
      expect(state.occupancy('unknown', 'c')).toBeNull();
      yield* send('VOICE_STATE_UPDATE', { guild_id: 'g', user_id: 'third', channel_id: 'c' });
      expect(state.occupancy('g', 'c')).toBe(3);
      yield* send('VOICE_STATE_UPDATE', { guild_id: 'g', user_id: 'third', channel_id: null });
      expect(state.occupancy('g', 'c')).toBe(2);
      yield* send('VOICE_STATE_UPDATE', { guild_id: 'g', user_id: 'third', channel_id: null });
      yield* send('VOICE_STATE_UPDATE', {
        guild_id: 'g',
        user_id: 'human',
        channel_id: 'c',
        self_mute: true,
      });
      yield* send('VOICE_STATE_UPDATE', { guild_id: 'g', user_id: 'human', channel_id: 'other' });
      expect(departures).toEqual([
        { guildId: 'g', channelId: 'c', userId: 'third' },
        { guildId: 'g', channelId: 'c', userId: 'human' },
      ]);
      off();
      yield* send('VOICE_STATE_UPDATE', { guild_id: 'g', user_id: 'human', channel_id: null });
      expect(departures).toHaveLength(2);
      yield* send('GUILD_DELETE', { id: 'g' });
      expect(state.occupancy('g', 'c')).toBeNull();
      yield* send('GUILD_CREATE', snapshot);
      yield* send('READY', { user: { id: 'self' } });
      expect(state.occupancy('g', 'c')).toBeNull();
    }).pipe(Effect.provide(layer), Effect.timeout('1 second')),
  );
});

it('reports arrivals and knows occupancy only after a complete guild snapshot, and invalidates it on reset/loss', async () => {
  const handlers = new Map<string, (data: unknown) => Effect.Effect<void>>();
  const gateway = Layer.succeed(DiscordGateway, {
    handleDispatch: (event: string, handler: (data: unknown) => Effect.Effect<void>) =>
      Effect.sync(() => {
        handlers.set(event, handler);
      }).pipe(Effect.andThen(Effect.never)),
  } as unknown as Context.Service.Shape<typeof DiscordGateway>);
  const layer = GuildState.layer.pipe(
    Layer.provide([gateway, Layer.succeed(DiscordREST, {} as DiscordREST['Service'])]),
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      const state = yield* GuildState;
      while (handlers.size < 4) yield* Effect.yieldNow;
      const send = (event: string, data: unknown) => handlers.get(event)!(data);
      const arrivals: VoiceArrival[] = [];
      const off = state.onArrival((arrival) => arrivals.push(arrival));
      expect(state.occupancy('g', 'c')).toBeNull();
      yield* send('READY', { user: { id: 'self' } });
      yield* send('VOICE_STATE_UPDATE', { guild_id: 'g', user_id: 'self', channel_id: 'c' });
      yield* send('VOICE_STATE_UPDATE', { guild_id: 'g', user_id: 'human', channel_id: 'c' });
      expect(state.occupancy('g', 'c')).toBeNull();
      yield* send('GUILD_CREATE', { id: 'g', members: [] });
      expect(state.occupancy('g', 'c')).toBeNull();
      const snapshot = {
        id: 'g',
        voice_states: [
          { user_id: 'self', channel_id: 'c' },
          { user_id: 'human', channel_id: 'c' },
        ],
      };
      yield* send('GUILD_CREATE', snapshot);
      expect(arrivals).toEqual([]);
      expect(state.occupancy('g', 'c')).toBe(2);
      expect(state.occupancy('g', 'empty')).toBe(0);
      expect(state.occupancy('unknown', 'c')).toBeNull();
      yield* send('VOICE_STATE_UPDATE', { guild_id: 'g', user_id: 'third', channel_id: 'c' });
      expect(state.occupancy('g', 'c')).toBe(3);
      yield* send('VOICE_STATE_UPDATE', {
        guild_id: 'g',
        user_id: 'third',
        channel_id: 'c',
        self_mute: true,
      });
      expect(arrivals).toEqual([{ guildId: 'g', channelId: 'c', userId: 'third' }]);
      yield* send('VOICE_STATE_UPDATE', { guild_id: 'g', user_id: 'third', channel_id: 'other' });
      expect(arrivals.at(-1)).toEqual({ guildId: 'g', channelId: 'other', userId: 'third' });
      yield* send('VOICE_STATE_UPDATE', { guild_id: 'g', user_id: 'third', channel_id: null });
      expect(state.occupancy('g', 'c')).toBe(2);
      expect(arrivals).toHaveLength(2);
      off();
      yield* send('VOICE_STATE_UPDATE', { guild_id: 'g', user_id: 'fourth', channel_id: 'c' });
      expect(arrivals).toHaveLength(2);
      yield* send('GUILD_DELETE', { id: 'g' });
      expect(state.occupancy('g', 'c')).toBeNull();
      yield* send('GUILD_CREATE', snapshot);
      yield* send('READY', { user: { id: 'self' } });
      expect(state.occupancy('g', 'c')).toBeNull();
    }).pipe(Effect.provide(layer), Effect.timeout('1 second')),
  );
});
