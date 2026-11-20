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
    'Run a shell command in the shared workspace. /conversations/<id>.jsonl are live transcripts; /notes is shared with the other agents, and /files holds what people placed for you. Standard text tools (cat, tail, grep, sed, jq) are available. There is no network here and no other programs: do not try to fetch a page or clone a repository, the background researcher does that.',
  parameters: Schema.Struct({ command: Schema.String }),
  success: Schema.String,
});

export const Handoff = Tool.make('handoff', {
  description:
    'Tell the speaker that work for a conversation is ready. Write the details to a file under /notes first; pass a short summary and the file path here. The speaker is given the file with the summary, so the note may be as long as the work needs.',
  parameters: Schema.Struct({
    sessionId: Schema.String,
    summary: Schema.String.annotate({
      description: 'One or two sentences the speaker can say aloud as they are.',
    }),
    notePath: Schema.String.annotate({
      description:
        'The file under /notes holding the full result, e.g. /notes/<conversationId>.md.',
    }),
  }),
  success: Schema.String,
});

/** The worker's shell: same name as the speaker's, so the model's habits carry over. */
export const WorkerShell = Tool.make('bash', {
  description:
    'Run a command in your sandbox: a real Linux shell with git, node, npm, python3, uv, curl, ripgrep and jq, and internet access. Each call is a fresh shell starting in /work; files persist, shell state does not. Repositories are checked out under /work/repos/<name> and throwaway files go under /work/scratch. /conversations/<id>.jsonl are live transcripts and /notes is shared with the other agents, and /files holds what people placed for you. Output is truncated when long, so filter it.',
  parameters: Schema.Struct({
    command: Schema.String,
    timeoutSeconds: Schema.optional(
      Schema.Number.annotate({ description: 'Give up after this long. Default 120, maximum 600.' }),
    ),
  }),
  success: Schema.String,
});

export const FetchWeb = Tool.make('web_fetch', {
  description:
    'Read a public web page (http or https) as Markdown. Long pages are cut off; use bash with curl in the sandbox when you need the raw bytes or a file download.',
  parameters: Schema.Struct({ url: Schema.String }),
  success: Schema.String,
});

export const SpeakerTools = Toolkit.make(Respond, Shell);
/** What every worker has. A provider's built-in tools (web search, …) are added per deployment. */
export const WorkerTools = Toolkit.make(WorkerShell, FetchWeb, Handoff);
