import { NodeRuntime } from '@effect/platform-node';
import { Config, Effect, Layer, References } from 'effect';
import { app } from './main.ts';

// runMain interrupts on SIGTERM/SIGINT and runs every finalizer (voice, gateway, health).
// Hard stop in case a finalizer hangs past the platform's grace period.
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sig, () => setTimeout(() => process.exit(1), 8_000).unref());
}

const LogLevelLive = Layer.effect(
  References.MinimumLogLevel,
  Effect.orDie(Config.LogLevel('LOG_LEVEL').pipe(Config.withDefault('Info'))),
);

NodeRuntime.runMain(Layer.launch(app.pipe(Layer.provide(LogLevelLive))));
