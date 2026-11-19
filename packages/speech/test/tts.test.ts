import { ConfigProvider, Effect } from 'effect';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { TextToSpeech, type SpeechOptions } from '../src/tts.ts';

afterEach(() => vi.unstubAllGlobals());

it.each([
  { options: undefined, voice: 'M1' },
  { options: { voice: 'F1' }, voice: 'F1' },
])('sends the configured speed and per-utterance voice: $voice', async ({ options, voice }) => {
  const audio = Uint8Array.of(79, 103, 103, 83);
  const fetch = vi.fn().mockResolvedValue(new Response(audio));
  vi.stubGlobal('fetch', fetch);
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      return yield* (yield* TextToSpeech).synthesize(
        'Hello.',
        options as SpeechOptions | undefined,
      );
    }).pipe(
      Effect.provide(TextToSpeech.openAiCompatible),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnvRecord({ TTS_URL: 'https://tts.example/v1', TTS_SPEED: '1.2' }),
      ),
    ),
  );
  expect(result).toEqual(audio);
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe('https://tts.example/v1/audio/speech');
  expect(JSON.parse(init.body)).toEqual({
    model: 'fiato',
    voice,
    input: 'Hello.',
    speed: 1.2,
    response_format: 'opus',
  });
});
