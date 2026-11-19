import { Schema } from 'effect';
import { Tool, Toolkit } from 'effect/ai';

export const Respond = Tool.make('respond', {
  description:
    'Say something aloud in a voice session. This is the only way anyone hears you. Returns what was actually spoken, which is less than you asked if someone talked over you.',
  parameters: Schema.Struct({
    sessionId: Schema.String.annotate({ description: 'The conversation to speak in.' }),
    text: Schema.String.annotate({
      description: 'The words to say, exactly as they should be spoken. Plain speech only.',
    }),
  }),
  success: Schema.String,
});

export const Shell = Tool.make('bash', {
  description:
    'Run a shell command in the shared workspace. /conversations/<id>.jsonl are live transcripts; /notes is shared with the other agents. Standard text tools (cat, tail, grep, sed, jq) are available; there is no network.',
  parameters: Schema.Struct({ command: Schema.String }),
  success: Schema.String,
});

export const Handoff = Tool.make('handoff', {
  description:
    'Tell the speaker that work for a conversation is ready. Write the details to a file under /notes first; pass a short summary and the file path here.',
  parameters: Schema.Struct({ sessionId: Schema.String, summary: Schema.String }),
  success: Schema.String,
});

export const SpeakerTools = Toolkit.make(Respond, Shell);
export const WorkerTools = Toolkit.make(Shell, Handoff);
