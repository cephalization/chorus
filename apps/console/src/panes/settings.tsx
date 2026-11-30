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
import { Page } from '@/components/layout';
import { Secrets } from '@/components/secrets';
import { Panel } from '@/components/stat';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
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
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from '@/components/ui/item';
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
    <Panel title="Your account" description={user.email}>
      <form onSubmit={(event) => void submit(event)}>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="account-name">Name</FieldLabel>
            <div className="flex gap-2">
              <Input
                id="account-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                maxLength={40}
                autoComplete="name"
              />
              <Button
                type="submit"
                variant="outline"
                disabled={state.busy || !name.trim() || name.trim() === user.name}
              >
                {state.busy && <Spinner />}
                Save
              </Button>
            </div>
            <FieldDescription>
              Shown on your lines in transcripts, and what the agent calls you. A session you are
              already in keeps the old name until you open it again.
            </FieldDescription>
            {state.error && <FieldError>{state.error}</FieldError>}
          </Field>
        </FieldGroup>
      </form>
    </Panel>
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
    <FieldGroup>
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
        {provider?.note && <FieldDescription>{provider.note}</FieldDescription>}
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
      <Field orientation="horizontal">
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
        <Alert variant="destructive">
          <AlertTitle>The models could not be {catalog ? 'changed' : 'loaded'}</AlertTitle>
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      )}
      <p className="text-muted-foreground text-sm">
        A provider can be chosen once it is set up for the runtime. A subscription is the
        recommended way: for Claude, run <code>claude setup-token</code>, set{' '}
        <code>CLAUDE_CODE_OAUTH_TOKEN</code> in <code>.env</code> and restart the runtime; for
        ChatGPT, run <code>docker compose exec chorus codex login --device-auth</code>. The other
        providers need their key in <code>.env</code>.
      </p>
      <div className="grid items-start gap-4 @4xl:grid-cols-2">
        {(['speaker', 'worker', 'pages'] as const).map((role) => (
          <Panel key={role} title={ROLE[role].title} description={ROLE[role].description}>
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
              <Skeleton className="h-64 w-full" />
            )}
          </Panel>
        ))}
      </div>
      <div className="flex items-center justify-end gap-3">
        <p className="text-muted-foreground text-sm">
          {state.saved && !changed
            ? 'Saved. Each agent uses its new model from its next turn, starting from a recap of the conversation.'
            : 'Providers are available when their key is in the environment the runtime was started with.'}
        </p>
        <Button onClick={() => void save()} disabled={!changed || !complete || state.busy}>
          {state.busy && <Spinner />}
          Save models
        </Button>
      </div>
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
    <Panel
      title="People"
      description="Everyone with an account can open every session, transcript and file, and change the models."
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="invite-code">Invite code</FieldLabel>
          <div className="flex gap-2">
            <Input id="invite-code" readOnly value={invite} className="font-mono" />
            <Button variant="outline" onClick={() => void copy()} disabled={!invite}>
              <Copy />
              {copied ? 'Copied' : 'Copy'}
            </Button>
            <Button
              variant="outline"
              onClick={() =>
                void request<{ invite: string }>('/api/console/invite', { method: 'POST' }).then(
                  (next) => setInvite(next.invite),
                  fail,
                )
              }
            >
              <RefreshCw />
              Replace
            </Button>
          </div>
          <FieldDescription>
            Someone with this code can make an account from the sign-in page. Replacing it stops the
            old one working; accounts already made are kept.
          </FieldDescription>
          {error && <FieldError>{error}</FieldError>}
        </Field>
      </FieldGroup>
      <ItemGroup className="mt-4 gap-1">
        {people?.map((person) => (
          <Item key={person.id} size="sm" variant="outline">
            <ItemContent className="min-w-0">
              <ItemTitle>
                <span className="truncate">{person.name}</span>
                {person.role === 'owner' && <Badge variant="secondary">owner</Badge>}
              </ItemTitle>
              <ItemDescription className="truncate">
                {person.email} · since {dateTime(person.createdAt)}
              </ItemDescription>
            </ItemContent>
            {person.role !== 'owner' && (
              <ItemActions>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove ${person.name}`}
                  onClick={() =>
                    void request<{ people: Person[] }>(
                      `/api/console/people?id=${encodeURIComponent(person.id)}`,
                      { method: 'DELETE' },
                    ).then((next) => setPeople(next.people), fail)
                  }
                >
                  <Trash2 />
                </Button>
              </ItemActions>
            )}
          </Item>
        ))}
      </ItemGroup>
    </Panel>
  );
};

/** Which model each agent runs on, the secrets, your account, and (for the owner) who has an account. */
export const Settings = () => {
  const user = useUser();
  return (
    <Page className="max-w-4xl">
      <Models />
      <Secrets />
      <div className="grid items-start gap-4 @4xl:grid-cols-2">
        <Account />
        {user.owner && <People />}
      </div>
    </Page>
  );
};
