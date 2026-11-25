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
    'Run a shell command in the shared workspace. /conversations/<id>.jsonl are live transcripts; /notes is shared with the other agents, and /files holds what people placed for you. Standard text tools (cat, tail, grep, sed, jq) are available. There is no network here and no other programs: do not try to fetch a page or clone a repository, the background worker does that.',
  parameters: Schema.Struct({ command: Schema.String }),
  success: Schema.String,
});

export const Handoff = Tool.make('handoff', {
  description:
    'Tell the speaker that work for a conversation is ready. Write the details to a file under /notes first; pass a short summary and the file path here. The speaker is given the file with the summary, so the note may be as long as the work needs.',
  parameters: Schema.Struct({
    sessionId: Schema.String,
    summary: Schema.String.annotate({
      description:
        'One or two sentences the speaker can say aloud as they are. Do not address anyone by name in them.',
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
    'Run a command in your sandbox: a real Linux development machine (Debian) with internet access, where you have sudo. Installed: git, gh, node, npm, pnpm, yarn, python3, uv, mise, build tools, curl, ripgrep, jq, and the system libraries a headless Chromium needs. Each call is a fresh shell starting in /work; files persist, shell state does not, and whatever a command leaves running is killed when it returns. To keep a process running (a dev server, a watcher), start it with `bgrun start <name> <command>`, then read it with `bgrun logs <name>` and end it with `bgrun stop <name>`; use the same for anything that may hang or run for minutes, so that you can read its output while it runs. Repositories are checked out under /work/repos/<name> and throwaway files go under /work/scratch. /conversations/<id>.jsonl are live transcripts and /notes is shared with the other agents, and /files holds what people placed for you. Output is truncated when long, so filter it. A command that times out returns what it had printed by then.',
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

export const Progress = Tool.make('progress', {
  description:
    'Tell the people waiting where long work stands, without ending the task. The speaker says it in a few words. Use it when a stage is finished or something they should know has come up, at most every couple of minutes; not for every step.',
  parameters: Schema.Struct({
    sessionId: Schema.String,
    text: Schema.String.annotate({
      description:
        'One sentence the speaker can say aloud as it is: what is done and what is next. No names.',
    }),
  }),
  success: Schema.String,
});

export const Show = Tool.make('show', {
  description:
    'Put files in front of the people in a conversation: they appear in its transcript, images drawn in place and other files as cards that open beside the conversation. Use it whenever you refer to a file: a note, a screenshot, a diagram, a document, a log. A path that is only named cannot be opened by the people reading.',
  parameters: Schema.Struct({
    sessionId: Schema.String,
    paths: Schema.Array(Schema.String).annotate({
      description:
        'Files under /notes, /work or /files, e.g. /notes/<conversationId>-shots/a.png. At most 12.',
    }),
    caption: Schema.optional(
      Schema.String.annotate({ description: 'One line saying what these files are.' }),
    ),
  }),
  success: Schema.String,
});

export const Preview = Tool.make('preview', {
  description:
    'Let the people in a conversation open a server you are running in the sandbox: a Preview button appears on that conversation in the console and leads to the port you give. Each conversation has one preview; calling it again replaces it. Start the server with bgrun first, bound to localhost or 0.0.0.0, and check that it answers.',
  parameters: Schema.Struct({
    sessionId: Schema.String,
    port: Schema.Number.annotate({
      description: 'The local port the server listens on. 0 takes the preview away.',
    }),
  }),
  success: Schema.String,
});

export const ViewImage = Tool.make('view_image', {
  description:
    'Look at an image file in the workspace (png, jpeg, gif or webp, up to 4 MB): a screenshot you took, a picture someone placed under /files. Use it to check what a page really looks like before you describe it.',
  parameters: Schema.Struct({
    path: Schema.String.annotate({ description: 'A file under /notes, /work or /files.' }),
  }),
  success: Schema.String,
});

export const SpeakerTools = Toolkit.make(Respond, Shell, Show);
/** What every worker has. A provider's built-in tools (web search, …) are added per deployment. */
export const WorkerTools = Toolkit.make(
  WorkerShell,
  FetchWeb,
  Progress,
  Show,
  Preview,
  ViewImage,
  Handoff,
);
