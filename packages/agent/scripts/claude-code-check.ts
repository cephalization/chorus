/**
 * Runs two turns through Claude Code on this machine's own Claude login and prints what the
 * session reports: streamed tool arguments, the tool call, its result, text, usage.
 *
 *   node packages/agent/scripts/claude-code-check.ts [model] [--search] [--image <file.png>]
 *
 * With --image, a tool hands the model that picture and it is asked what it shows.
 */
import { readFileSync } from 'node:fs';
import { openClaudeCodeSession } from '../src/claude-code.ts';

const imageAt = process.argv.indexOf('--image');
const image = imageAt > 0 ? process.argv[imageAt + 1] : undefined;

const started = Date.now();
const at = () => `${String(Date.now() - started).padStart(6)}ms`;
const session = openClaudeCodeSession({
  model: process.argv[2] ?? 'claude-haiku-5-5',
  system:
    'You are a voice agent. Text you write is never heard. To say anything, call the respond tool. Keep it to one short sentence.',
  token: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? '',
  webSearch: process.argv.includes('--search'),
  tools: [
    {
      name: 'respond',
      description: 'Say something aloud.',
      inputSchema: {
        type: 'object',
        properties: { sessionId: { type: 'string' }, text: { type: 'string' } },
        required: ['sessionId', 'text'],
      },
    },
    ...(image
      ? [
          {
            name: 'view_image',
            description: 'Look at an image file.',
            inputSchema: {
              type: 'object',
              properties: { path: { type: 'string' } },
              required: ['path'],
            },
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
  log: (line) => console.log(at(), 'stderr', line),
  ...(process.env.CLAUDE_CODE_OAUTH_TOKEN
    ? {}
    : {
        env: Object.fromEntries(
          Object.entries(process.env).filter(
            ([k, v]) => v !== undefined && !/^(ANTHROPIC|CLAUDE)/.test(k),
          ),
        ) as Record<string, string>,
      }),
});
const turn = async (message: string) => {
  console.log(at(), 'SEND', message);
  await session.send(message, (part) => console.log(at(), JSON.stringify(part)));
  console.log(at(), 'DONE');
};
try {
  await turn('Conversation s1. Sam said: "What is two plus two?"');
  await turn(
    image
      ? 'Conversation s1. Sam said: "Look at the image at /notes/demo.png with view_image and read me the text you can see in it."'
      : process.argv.includes('--search')
        ? 'Conversation s1. Sam said: "Search the web: who won the most recent Formula 1 race?"'
        : 'Conversation s1. Sam said: "And times three?"',
  );
} finally {
  session.close();
}
process.exit(0);
