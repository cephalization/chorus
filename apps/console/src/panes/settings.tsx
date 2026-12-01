import type {
  AgentRole,
  Effort,
  ModelCatalog,
  ModelChoice,
  ProviderId,
  ProviderInfo,
} from '@chorus/core/models';
import { Copy, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Integrations } from '@/components/integrations';
import { Frame } from '@/components/layout';
import { Secrets } from '@/components/secrets';
import { Row, Rows, Section, Sections } from '@/components/settings-layout';
import { ToneBadge } from '@/components/status';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { auth, useUser } from '@/lib/auth';
import { at } from '@/lib/base';
import { dateTime } from '@/lib/format';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const request = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(at(path), init);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(
      body.error ??
        (res.status === 502 || res.status === 404
          ? 'The runtime did not answer. Agents may be off: no model provider has a key.'
          : `HTTP ${res.status}`),
    );
  }
  return body;
};

const Account = () => {
  const user = useUser();
  const [name, setName] = useState(user.name);
  const [state, setState] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setState({ busy: true });
    const result = await auth.updateUser({ name: name.trim() });
    setState({ busy: false, ...(result.error ? { error: result.error.message ?? 'Failed' } : {}) });
  };
  return (
    <Sections>
      <Section
        title="Your name"
        description="Shown on your lines in transcripts, and what the agent calls you. A session you are already in keeps the old name until you open it again."
      >
        <form onSubmit={(event) => void submit(event)}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="account-name">Name</FieldLabel>
              <Input
                id="account-name"
                name="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                maxLength={40}
                autoComplete="name"
                className="max-w-sm"
              />
              {state.error && <FieldError>{state.error}</FieldError>}
            </Field>
            <div className="flex justify-end">
              <Button
                type="submit"
                disabled={state.busy || !name.trim() || name.trim() === user.name}
              >
                {state.busy && <Spinner />}
                Save name
              </Button>
            </div>
          </FieldGroup>
        </form>
      </Section>
      <Section title="Email" description="What you sign in with. It cannot be changed here.">
        <p className="font-mono text-sm">{user.email}</p>
      </Section>
    </Sections>
  );
};

const ROLE: Record<AgentRole, { title: string; description: string }> = {
  speaker: {
    title: 'Speaker',
    description: 'Answers in the room. A fast model matters here: people wait for its first word.',
  },
  worker: {
    title: 'Background worker',
    description:
      'Researches and writes code in the sandbox. It can take minutes, so use a strong model.',
  },
  pages: {
    title: 'Page writer',
    description:
      'Turns what the speaker or a worker gives it into a page to look at. People are waiting for the page, so a fast model fits.',
  },
};
const CUSTOM = '(custom)';
const DEFAULT_EFFORT = 'default';

const RoleForm = ({
  role,
  choice,
  providers,
  onChange,
}: {
  role: AgentRole;
  choice: ModelChoice;
  providers: ReadonlyArray<ProviderInfo>;
  onChange: (next: ModelChoice) => void;
}) => {
  const provider = providers.find((p) => p.id === choice.provider);
  const listed = provider?.models ?? [];
  // A model id that is not in the list is typed by hand.
  const [custom, setCustom] = useState(!listed.includes(choice.model));
  const pickProvider = (id: ProviderId) => {
    const next = providers.find((p) => p.id === id);
    if (!next) return;
    setCustom(next.models.length === 0);
    onChange({ provider: id, model: next.models[0] ?? '', webSearch: next.webSearch });
  };
  return (
    <FieldGroup className="@container gap-4">
      <div className="grid items-start gap-4 @md:grid-cols-2">
        <Field>
          <FieldLabel htmlFor={`${role}-provider`}>Provider</FieldLabel>
          <Select value={choice.provider} onValueChange={(id) => pickProvider(id as ProviderId)}>
            <SelectTrigger id={`${role}-provider`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {providers.map((p) => (
                <SelectItem key={p.id} value={p.id} disabled={!p.configured}>
                  {p.name}
                  {!p.configured && (
                    <span className="text-muted-foreground font-mono text-xs">needs {p.env}</span>
                  )}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${role}-model`}>Model</FieldLabel>
          {listed.length > 0 && (
            <Select
              value={custom ? CUSTOM : choice.model}
              onValueChange={(model) => {
                setCustom(model === CUSTOM);
                if (model !== CUSTOM) onChange({ ...choice, model });
              }}
            >
              <SelectTrigger id={`${role}-model`} className="w-full font-mono text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {listed.map((model) => (
                  <SelectItem key={model} value={model} className="font-mono text-xs">
                    {model}
                  </SelectItem>
                ))}
                <SelectItem value={CUSTOM}>Another model id…</SelectItem>
              </SelectContent>
            </Select>
          )}
          {(custom || listed.length === 0) && (
            <Input
              id={listed.length ? undefined : `${role}-model`}
              aria-label="Model id"
              className="font-mono text-xs"
              placeholder="The model id, as the provider names it"
              value={choice.model}
              onChange={(event) => onChange({ ...choice, model: event.target.value })}
            />
          )}
        </Field>
        <Field>
          <FieldLabel htmlFor={`${role}-effort`}>Reasoning effort</FieldLabel>
          <Select
            value={choice.effort ?? DEFAULT_EFFORT}
            onValueChange={(effort) => {
              const { effort: _dropped, ...rest } = choice;
              onChange(effort === DEFAULT_EFFORT ? rest : { ...rest, effort: effort as Effort });
            }}
          >
            <SelectTrigger id={`${role}-effort`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={DEFAULT_EFFORT}>The provider's default</SelectItem>
              <SelectItem value="low">Low</SelectItem>
              <SelectItem value="medium">Medium</SelectItem>
              <SelectItem value="high">High</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field orientation="horizontal" className="@md:pt-6">
          <FieldContent>
            <FieldLabel htmlFor={`${role}-search`}>Web search</FieldLabel>
            <FieldDescription>
              {provider?.webSearch
                ? "The provider's own search, run on its side."
                : 'This provider has no search of its own. The worker can still read pages it knows the address of.'}
            </FieldDescription>
          </FieldContent>
          <Switch
            id={`${role}-search`}
            checked={choice.webSearch && provider?.webSearch === true}
            disabled={!provider?.webSearch}
            onCheckedChange={(webSearch) => onChange({ ...choice, webSearch })}
          />
        </Field>
      </div>
      {provider?.note && <p className="text-muted-foreground text-sm">{provider.note}</p>}
    </FieldGroup>
  );
};

const Models = () => {
  const [catalog, setCatalog] = useState<ModelCatalog>();
  const [draft, setDraft] = useState<ModelCatalog['settings']>();
  const [state, setState] = useState<{ busy: boolean; error?: string; saved?: boolean }>({
    busy: false,
  });
  useEffect(() => {
    request<ModelCatalog>('/api/models').then(
      (loaded) => {
        setCatalog(loaded);
        setDraft(loaded.settings);
      },
      (e: unknown) => setState({ busy: false, error: message(e) }),
    );
  }, []);
  const save = async () => {
    setState({ busy: true });
    try {
      const saved = await request<ModelCatalog>('/api/models', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(draft),
      });
      setCatalog(saved);
      setDraft(saved.settings);
      setState({ busy: false, saved: true });
    } catch (e) {
      setState({ busy: false, error: message(e) });
    }
  };
  const changed = JSON.stringify(draft) !== JSON.stringify(catalog?.settings);
  const complete =
    draft?.speaker.model.trim() && draft.worker.model.trim() && draft.pages.model.trim();
  return (
    <>
      {state.error && (
        <Alert variant="destructive" className="max-w-5xl">
          <AlertTitle>The models could not be {catalog ? 'changed' : 'loaded'}</AlertTitle>
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      )}
      {/* Without the list of providers there is nothing to choose from. */}
      {(catalog || !state.error) && (
        <Sections className={state.error ? 'pt-6' : undefined}>
          {(['speaker', 'worker', 'pages'] as const).map((role) => (
            <Section key={role} title={ROLE[role].title} description={ROLE[role].description}>
              {catalog && draft ? (
                <RoleForm
                  key={draft[role].provider}
                  role={role}
                  choice={draft[role]}
                  providers={catalog.providers}
                  onChange={(next) => {
                    setDraft({ ...draft, [role]: next });
                    setState({ busy: false });
                  }}
                />
              ) : (
                <Skeleton className="h-40 w-full" />
              )}
            </Section>
          ))}
          <Section
            title="Providers"
            description={
              <>
                A provider can be chosen once it is set up for the runtime. A subscription is the
                recommended way: for Claude, run <code>claude setup-token</code>, set{' '}
                <code>CLAUDE_CODE_OAUTH_TOKEN</code> in <code>.env</code> and restart the runtime;
                for ChatGPT, run <code>docker compose exec chorus codex login --device-auth</code>.
                The other providers need their key in <code>.env</code>.
              </>
            }
          >
            {catalog ? (
              <Rows>
                {catalog.providers.map((provider) => (
                  <Row
                    key={provider.id}
                    title={<span className="truncate">{provider.name}</span>}
                    description={
                      provider.configured ? undefined : (
                        <>
                          Needs <code className="font-mono">{provider.env}</code>
                        </>
                      )
                    }
                  >
                    <ToneBadge tone={provider.configured ? 'live' : 'muted'}>
                      {provider.configured ? 'set up' : 'not set up'}
                    </ToneBadge>
                  </Row>
                ))}
              </Rows>
            ) : (
              !state.error && <Skeleton className="h-24 w-full" />
            )}
          </Section>
        </Sections>
      )}
      {/* Stays in view at the bottom of the tab while there is something to save. */}
      {(changed || state.saved) && draft && (
        <div className="bg-background sticky bottom-0 -mx-4 mt-6 flex flex-wrap items-center justify-end gap-3 border-t px-4 py-3 @3xl:-mx-6 @3xl:px-6">
          <p className="text-muted-foreground min-w-0 flex-1 text-sm">
            {changed
              ? 'You have changes that are not saved.'
              : 'Saved. Each agent uses its new model from its next turn, starting from a recap of the conversation.'}
          </p>
          {changed && (
            <Button
              variant="ghost"
              onClick={() => {
                setDraft(catalog?.settings);
                setState({ busy: false });
              }}
            >
              Discard
            </Button>
          )}
          <Button onClick={() => void save()} disabled={!changed || !complete || state.busy}>
            {state.busy && <Spinner />}
            Save models
          </Button>
        </div>
      )}
    </>
  );
};

type Person = {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: 'owner' | 'member';
  readonly createdAt: number;
};

const People = () => {
  const [people, setPeople] = useState<ReadonlyArray<Person>>();
  const [invite, setInvite] = useState('');
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  const fail = (e: unknown) => setError(message(e));
  useEffect(() => {
    request<{ people: Person[]; invite: string }>('/api/console/people').then((loaded) => {
      setPeople(loaded.people);
      setInvite(loaded.invite);
    }, fail);
  }, []);
  const copy = () =>
    navigator.clipboard.writeText(invite).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }, fail);
  return (
    <Sections>
      <Section
        title="Invite code"
        description="Someone with this code can make an account from the sign-in page. Replacing it stops the old one working. Accounts already made are kept."
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="invite-code">Code</FieldLabel>
            <div className="flex flex-wrap gap-2">
              <Input
                id="invite-code"
                name="invite"
                readOnly
                value={invite}
                className="basis-full font-mono @md:min-w-40 @md:flex-1 @md:basis-0"
              />
              <Button variant="outline" onClick={() => void copy()} disabled={!invite}>
                <Copy />
                {copied ? 'Copied' : 'Copy'}
              </Button>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button variant="outline">
                    <RefreshCw />
                    Replace
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Replace the invite code?</AlertDialogTitle>
                    <AlertDialogDescription>
                      The code you have given out stops working. Accounts already made with it are
                      kept.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Keep it</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() =>
                        void request<{ invite: string }>('/api/console/invite', {
                          method: 'POST',
                        }).then((next) => setInvite(next.invite), fail)
                      }
                    >
                      Replace
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
            {error && <FieldError>{error}</FieldError>}
          </Field>
        </FieldGroup>
      </Section>
      <Section
        title="Accounts"
        description="Everyone with an account can open every session, transcript and file, and change the models."
      >
        {people ? (
          <Rows>
            {people.map((person) => (
              <Row
                key={person.id}
                title={
                  <>
                    <span className="truncate">{person.name}</span>
                    {person.role === 'owner' && <Badge variant="secondary">owner</Badge>}
                  </>
                }
                description={
                  <span className="tabular-nums">
                    {person.email} · since {dateTime(person.createdAt)}
                  </span>
                }
              >
                {person.role !== 'owner' && (
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button variant="ghost" size="icon" aria-label={`Remove ${person.name}`}>
                        <Trash2 />
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Remove {person.name}?</AlertDialogTitle>
                        <AlertDialogDescription>
                          Their account ({person.email}) is deleted and they are signed out. What
                          they said in sessions is kept.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Keep</AlertDialogCancel>
                        <AlertDialogAction
                          variant="destructive"
                          onClick={() =>
                            void request<{ people: Person[] }>(
                              `/api/console/people?id=${encodeURIComponent(person.id)}`,
                              { method: 'DELETE' },
                            ).then((next) => setPeople(next.people), fail)
                          }
                        >
                          Remove
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                )}
              </Row>
            ))}
          </Rows>
        ) : (
          !error && <Skeleton className="h-12 w-full" />
        )}
      </Section>
    </Sections>
  );
};

const TAB_KEY = 'chorus-settings-tab';
type Tab = 'models' | 'secrets' | 'integrations' | 'account' | 'people';
const TABS: ReadonlyArray<{ id: Tab; label: string; ownerOnly?: boolean }> = [
  { id: 'models', label: 'Models' },
  { id: 'secrets', label: 'Secrets' },
  { id: 'integrations', label: 'Integrations' },
  { id: 'account', label: 'Account' },
  { id: 'people', label: 'People', ownerOnly: true },
];
const savedTab = (): string | null => {
  try {
    return localStorage.getItem(TAB_KEY);
  } catch {
    return null;
  }
};

/**
 * The settings, a group at a time: which model each agent runs on, the secrets, your account,
 * and (for the owner) who has an account. The group shown last is shown again next time.
 */
export const Settings = () => {
  const user = useUser();
  const tabs = TABS.filter((tab) => !tab.ownerOnly || user.owner);
  const [tab, setTab] = useState<Tab>(() =>
    // Executor sends the browser back here after a connection: show how it went.
    new URLSearchParams(location.search).has('executor')
      ? 'integrations'
      : (tabs.find((candidate) => candidate.id === savedTab())?.id ?? 'models'),
  );
  return (
    <Tabs
      value={tab}
      onValueChange={(next) => {
        setTab(next as Tab);
        try {
          localStorage.setItem(TAB_KEY, next);
        } catch {
          // Storage is blocked: the choice lasts until the tab is closed.
        }
      }}
      className="@container h-full gap-0"
    >
      <Frame>
        {/* The strip scrolls sideways when the tab is too narrow for the tab names. */}
        <div className="shrink-0 overflow-x-auto border-b px-2 @3xl:px-4">
          <TabsList variant="line" className="h-10">
            {tabs.map(({ id, label }) => (
              <TabsTrigger key={id} value={id} className="flex-none px-2">
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="p-4 @3xl:p-6">
            {/* Kept while another group is shown, so that changes not saved yet are not lost. */}
            <TabsContent value="models" forceMount className="data-[state=inactive]:hidden">
              <Models />
            </TabsContent>
            <TabsContent value="secrets">
              <Secrets />
            </TabsContent>
            <TabsContent value="integrations">
              <Integrations />
            </TabsContent>
            <TabsContent value="account">
              <Account />
            </TabsContent>
            {user.owner && (
              <TabsContent value="people">
                <People />
              </TabsContent>
            )}
          </div>
        </div>
      </Frame>
    </Tabs>
  );
};
