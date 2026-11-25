/**
 * The words the runtime and the console share about model choice: which providers exist, and
 * what a choice of model for an agent looks like. No code that talks to a provider is here.
 */
export const PROVIDER_IDS = [
  'anthropic',
  'claude',
  'chatgpt',
  'openai',
  'openrouter',
  'google',
  'compatible',
] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const ROLES = ['speaker', 'worker', 'pages'] as const;
/**
 * The speaker talks in the room; the worker is the background agent; the page writer turns
 * what either of them gives it into a page to look at.
 */
export type AgentRole = (typeof ROLES)[number];

export const EFFORTS = ['low', 'medium', 'high'] as const;
export type Effort = (typeof EFFORTS)[number];

export type ModelChoice = {
  readonly provider: ProviderId;
  readonly model: string;
  /** Use the provider's built-in web search, where it has one. */
  readonly webSearch: boolean;
  /** Reasoning effort; left out, the provider's default applies. */
  readonly effort?: Effort | undefined;
};

export type ModelSettings = { readonly [Role in AgentRole]: ModelChoice };

export type ProviderInfo = {
  readonly id: ProviderId;
  readonly name: string;
  /** The environment variable, or the step, that makes it available. */
  readonly env: string;
  readonly configured: boolean;
  readonly webSearch: boolean;
  /** Model ids to offer. Any other id can still be typed in. */
  readonly models: ReadonlyArray<string>;
  readonly note?: string | undefined;
};

export type ModelCatalog = {
  readonly providers: ReadonlyArray<ProviderInfo>;
  readonly settings: ModelSettings;
};
