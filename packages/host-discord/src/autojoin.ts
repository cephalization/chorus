import { DiscordREST } from 'dfx';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Config, Context, Effect, Layer, Option } from 'effect';
import { BotConfig } from './config.ts';
import { GuildState } from './guild-state.ts';
import { checkJoin } from './join-check.ts';
import { Sessions } from './sessions.ts';

export type FollowResult =
  | { readonly kind: 'joined' }
  | { readonly kind: 'already' }
  /** The bot is in a call with other people; it won't abandon them. */
  | { readonly kind: 'busy'; readonly channelId: string }
  | { readonly kind: 'failed'; readonly reason: string };

/** Who wants to be followed into voice. Kept on disk when CHORUS_HOME is set (survives deploys). */
type Store = {
  readonly get: (guildId: string, userId: string) => Effect.Effect<boolean>;
  readonly set: (guildId: string, userId: string, on: boolean) => Effect.Effect<void>;
};

const memoryStore = (
  initial: Iterable<string> = [],
  persist?: (keys: string[]) => Promise<void>,
) => {
  const on = new Set<string>(initial);
  return {
    get: (g, u) => Effect.sync(() => on.has(`${g}:${u}`)),
    set: (g, u, v) =>
      Effect.suspend(() => {
        if (v) on.add(`${g}:${u}`);
        else on.delete(`${g}:${u}`);
        if (!persist) return Effect.void;
        return Effect.tryPromise(() => persist([...on].sort())).pipe(
          Effect.catch((e) => Effect.logWarning('autojoin write failed', e)),
        );
      }),
  } satisfies Store;
};

/** `<CHORUS_HOME>/hosts/discord/autojoin.json`: a JSON array of `guildId:userId`. */
const fileStore = (home: string) =>
  Effect.promise(async () => {
    const dir = join(home, 'hosts', 'discord');
    const file = join(dir, 'autojoin.json');
    const saved = await readFile(file, 'utf8').then(
      (text) => JSON.parse(text) as unknown,
      () => [],
    );
    const initial = Array.isArray(saved) ? saved.filter((k) => typeof k === 'string') : [];
    return memoryStore(initial, async (keys) => {
      await mkdir(dir, { recursive: true });
      await writeFile(`${file}.tmp`, JSON.stringify(keys));
      await rename(`${file}.tmp`, file);
    });
  });

/**
 * `/autojoin`: follow opted-in users into voice when they join a channel, unless the bot is
 * already in a call with other people.
 */
export class AutoJoin extends Context.Service<
  AutoJoin,
  {
    readonly enabled: (guildId: string, userId: string) => Effect.Effect<boolean>;
    readonly set: (guildId: string, userId: string, on: boolean) => Effect.Effect<void>;
    readonly follow: (
      guildId: string,
      userId: string,
      channelId: string,
    ) => Effect.Effect<FollowResult>;
  }
>()('@chorus/host-discord/AutoJoin') {
  static readonly layer = Layer.effect(
    AutoJoin,
    Effect.gen(function* () {
      const config = yield* BotConfig;
      const guilds = yield* GuildState;
      const sessions = yield* Sessions;
      const rest = yield* DiscordREST;
      const home = yield* Config.String('CHORUS_HOME').pipe(Config.option);
      const store = Option.isSome(home) ? yield* fileStore(home.value) : memoryStore();

      const follow = (
        guildId: string,
        _userId: string,
        channelId: string,
      ): Effect.Effect<FollowResult> =>
        Effect.gen(function* () {
          const current = yield* sessions.get(guildId);
          if (Option.isSome(current)) {
            const { channelId: here } = current.value;
            if (here === channelId) return { kind: 'already' } as const;
            // Occupancy includes the bot itself.
            if ((guilds.occupancy(guildId, here) ?? 2) > 1) {
              return { kind: 'busy', channelId: here } as const;
            }
          }
          const check = yield* checkJoin(guildId, channelId).pipe(
            Effect.provideService(DiscordREST, rest),
            Effect.provideService(GuildState, guilds),
          );
          if (!check.ok) return { kind: 'failed', reason: check.reason } as const;
          const r = yield* sessions.join(guildId, channelId);
          return r.kind === 'failed'
            ? ({ kind: 'failed', reason: r.reason } as const)
            : ({ kind: r.kind } as const);
        }).pipe(
          Effect.catch((e) =>
            Effect.succeed<FollowResult>({ kind: 'failed', reason: `Discord error: ${String(e)}` }),
          ),
        );

      const run = Effect.runForkWith(yield* Effect.context<never>());
      const off = guilds.onArrival(
        ({ guildId, channelId, userId }) =>
          void run(
            Effect.gen(function* () {
              if (!config.actionsEnabled || !(yield* store.get(guildId, userId))) return;
              if (userId === (yield* guilds.selfId)) return;
              const r = yield* follow(guildId, userId, channelId);
              yield* Effect.logInfo('autojoin', { guildId, userId, channelId, result: r.kind });
            }),
          ),
      );
      yield* Effect.addFinalizer(() => Effect.sync(off));

      return AutoJoin.of({ enabled: store.get, set: store.set, follow });
    }),
  );

  /** In-memory preferences; follow always reports `already`. */
  static readonly layerTest = Layer.sync(AutoJoin, () => {
    const store = memoryStore();
    return AutoJoin.of({
      enabled: store.get,
      set: store.set,
      follow: () => Effect.succeed({ kind: 'already' }),
    });
  });
}
