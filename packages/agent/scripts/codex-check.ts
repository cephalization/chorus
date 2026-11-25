/**
 * Runs turns through Codex on the ChatGPT plan signed in under CODEX_HOME (default ~/.codex;
 * sign in with `codex login`) and prints what the session reports.
 *
 *   node packages/agent/scripts/codex-check.ts [model] [--search] [--image <file.png>]
 *
 * The first turn asks for a spoken answer, the second asks the model which tools it has, so
 * that a built-in Codex tool left switched on shows up. With --image, a tool hands the model
 * that picture and it is asked what it shows.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { openCodexSession } from '../src/codex.ts';

const args = process.argv.slice(2);
const imageAt = args.indexOf('--image');
const image = imageAt >= 0 ? args[imageAt + 1] : undefined;
const model = args.find((a, i) => !a.startsWith('--') && i !== imageAt + 1) ?? 'gpt-6.1-terra';

const started = Date.now();
const at = () => `${String(Date.now() - started).padStart(6)}ms`;
const text = { type: 'string' };
const session = openCodexSession({
  model,
  system:
    'You are a voice agent. Text you write is never heard. To say anything, call the respond tool. Keep it to one short sentence.',
  home: process.env.CODEX_HOME ?? join(homedir(), '.codex'),
  webSearch: args.includes('--search'),
  effort: 'low',
  tools: [
    {
      name: 'respond',
      description: 'Say something aloud.',
      inputSchema: {
        type: 'object',
        properties: { sessionId: text, text },
        required: ['sessionId', 'text'],
      },
    },
    ...(image
      ? [
          {
            name: 'view_image',
            description: 'Look at an image file.',
            inputSchema: { type: 'object', properties: { path: text }, required: ['path'] },
          },
        ]
      : []),
  ],
  call: async (name, params, id) => {
    console.log(at(), 'RUN', name, id, JSON.stringify(params));
    if (name === 'view_image' && image) {
      return {
        text: 'The image:',
        failed: false,
        image: { mediaType: 'image/png', data: readFileSync(image).toString('base64') },
      };
    }
    return { text: 'Spoken.', failed: false };
  },
  log: (line) => console.log(at(), 'log', line),
});
const turn = async (message: string) => {
  console.log(at(), 'SEND', message);
  await session.send(message, (part) => console.log(at(), JSON.stringify(part)));
  console.log(at(), 'DONE');
};
try {
  await turn('Conversation s1. Sam said: "What is two plus two?"');
  await turn(
    'Conversation s1. Sam said: "Name every tool you can call, exactly as it is named to you, and say whether you can run shell commands or edit files."',
  );
  if (image) {
    await turn(
      'Conversation s1. Sam said: "Look at the image at /notes/demo.png with view_image and read me the text you can see in it."',
    );
  } else if (args.includes('--search')) {
    await turn(
      'Conversation s1. Sam said: "Search the web: who won the most recent Formula 1 race?"',
    );
  }
} catch (error) {
  console.log(at(), 'FAILED', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  session.close();
}
process.exit();
