import { KeyRound, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Panel } from '@/components/stat';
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
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { useUser } from '@/lib/auth';
import { at } from '@/lib/base';
import { Ago } from '@/lib/time';
import { useFiles } from '@/lib/files';

/** A secret as the runtime lists it. There is no value: the runtime never sends one. */
type Secret = {
  readonly name: string;
  readonly ownerId: string;
  readonly owner: string;
  readonly shared: boolean;
  readonly lastUsedAt: number | null;
};
/** A file under /files that looks like a credential, and the names in it that can be moved. */
type Found = { readonly path: string; readonly reason: string; readonly names: string[] };
type Listing = { readonly ready: boolean; readonly secrets: Secret[]; readonly found: Found[] };

const call = async (path: string, init?: RequestInit): Promise<Listing> => {
  const res = await fetch(at(path), init);
  const body = (await res.json().catch(() => ({}))) as Listing & { error?: string };
  if (!res.ok) {
    throw new Error(
      body.error ??
        (res.status === 502
          ? 'The runtime did not answer.'
          : `The runtime answered ${res.status}.`),
    );
  }
  return body;
};
const send = (method: string, path: string, body?: unknown) =>
  call(path, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });

const Remove = ({ secret, onRemove }: { secret: Secret; onRemove: () => void }) => (
  <AlertDialog>
    <AlertDialogTrigger asChild>
      <Button variant="ghost" size="icon" aria-label={`Delete ${secret.name}`}>
        <Trash2 />
      </Button>
    </AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Delete {secret.name}?</AlertDialogTitle>
        <AlertDialogDescription>
          Commands that name it stop working. The value cannot be read back, so keep a copy
          elsewhere if you will need it again.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Keep</AlertDialogCancel>
        <AlertDialogAction variant="destructive" onClick={onRemove}>
          Delete
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
);

/**
 * The secrets: credentials for the workers' commands, by name. A value is typed here once and
 * is not shown again. The owner is also shown files under /files that look like credentials,
 * with a way to move them here.
 */
export const Secrets = () => {
  const user = useUser();
  const { version } = useFiles();
  const [listing, setListing] = useState<Listing>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [shared, setShared] = useState(false);
  const valueInput = useRef<HTMLInputElement>(null);

  const run = (work: Promise<Listing>, then?: () => void) => {
    setBusy(true);
    setError(undefined);
    work.then(
      (next) => {
        setListing(next);
        setBusy(false);
        then?.();
      },
      (e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
        setBusy(false);
      },
    );
  };
  // Asked again when a file changes: that is when a credential appears under /files or goes.
  useEffect(() => {
    call('/api/secrets').then(setListing, (e: unknown) =>
      setError(e instanceof Error ? e.message : String(e)),
    );
  }, [version]);

  const existing = listing?.secrets.find((s) => s.name === name.trim());
  const submit = (event: FormEvent) => {
    event.preventDefault();
    run(send('PUT', '/api/secrets', { name: name.trim(), value, shared }), () => {
      setName('');
      setValue('');
      setShared(false);
    });
  };

  return (
    <Panel
      title="Secrets"
      description="Credentials for the workers' commands: a GitHub token, an API key. A value is kept encrypted by the runtime and is never shown again, here or to a model. A worker names the secrets a command needs; that command gets them in its environment, and their values are taken out of what it prints."
    >
      <div className="flex flex-col gap-4">
        {listing?.found.map((found) => (
          <Alert key={found.path}>
            <TriangleAlert />
            <AlertTitle>
              <code className="font-mono">/{found.path}</code> looks like {found.reason}
            </AlertTitle>
            <AlertDescription>
              <p>
                Everyone signed in can open it in Files, and every agent can read it from its shell.
                {found.names.length === 0 &&
                  ' Add what it holds as a secret below, then delete the file in Files.'}
              </p>
              {found.names.length > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  disabled={busy}
                  onClick={() =>
                    run(send('POST', '/api/secrets/move', { path: found.path, shared: false }))
                  }
                >
                  Move {found.names.join(', ')} into secrets and delete the file
                </Button>
              )}
            </AlertDescription>
          </Alert>
        ))}

        {!listing ? (
          error ? null : (
            <Skeleton className="h-12 w-full" />
          )
        ) : listing.secrets.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {listing.ready
              ? 'No secrets yet.'
              : 'The secret store is not ready: it needs the operations database.'}
          </p>
        ) : (
          <ItemGroup className="gap-1">
            {listing.secrets.map((secret) => {
              const mine = secret.ownerId === user.id;
              return (
                <Item key={secret.name} size="sm" variant="outline">
                  <ItemContent className="min-w-0">
                    <ItemTitle>
                      <KeyRound className="text-muted-foreground size-3.5 shrink-0" />
                      <span className="truncate font-mono">{secret.name}</span>
                      <Badge variant="secondary">
                        {secret.shared
                          ? "everyone's work"
                          : `${mine ? 'your' : `${secret.owner}'s`} work only`}
                      </Badge>
                    </ItemTitle>
                    <ItemDescription className="truncate">
                      {mine ? 'Yours' : `Added by ${secret.owner}`} ·{' '}
                      {secret.lastUsedAt ? (
                        <>
                          last used <Ago t={secret.lastUsedAt} />
                        </>
                      ) : (
                        'not used yet'
                      )}
                    </ItemDescription>
                  </ItemContent>
                  {(mine || user.owner) && (
                    <ItemActions>
                      {mine && (
                        <>
                          <Switch
                            checked={secret.shared}
                            disabled={busy}
                            aria-label={`Work asked for by others may use ${secret.name}`}
                            onCheckedChange={(next) =>
                              run(send('PUT', '/api/secrets', { name: secret.name, shared: next }))
                            }
                          />
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setName(secret.name);
                              setShared(secret.shared);
                              setValue('');
                              valueInput.current?.focus();
                            }}
                          >
                            Replace
                          </Button>
                        </>
                      )}
                      <Remove
                        secret={secret}
                        onRemove={() =>
                          run(
                            send('DELETE', `/api/secrets?name=${encodeURIComponent(secret.name)}`),
                          )
                        }
                      />
                    </ItemActions>
                  )}
                </Item>
              );
            })}
          </ItemGroup>
        )}

        <form onSubmit={submit}>
          <FieldGroup>
            <div className="grid gap-4 @2xl:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="secret-name">Name</FieldLabel>
                <Input
                  id="secret-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="GH_TOKEN"
                  className="font-mono"
                  spellCheck={false}
                  autoComplete="off"
                  autoCapitalize="off"
                  required
                  maxLength={64}
                />
                <FieldDescription>
                  The environment variable a command gets it as. <code>GH_TOKEN</code> is what{' '}
                  <code>gh</code> and <code>git</code> read for GitHub.
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="secret-value">Value</FieldLabel>
                <Input
                  id="secret-value"
                  ref={valueInput}
                  type="password"
                  value={value}
                  onChange={(event) => setValue(event.target.value)}
                  className="font-mono"
                  spellCheck={false}
                  autoComplete="new-password"
                  required
                  minLength={8}
                />
                <FieldDescription>Not shown again after it is saved.</FieldDescription>
              </Field>
            </div>
            <Field orientation="horizontal">
              <Switch id="secret-shared" checked={shared} onCheckedChange={setShared} />
              <FieldContent>
                <FieldLabel htmlFor="secret-shared">Work asked for by others may use it</FieldLabel>
                <FieldDescription>
                  Off: only work you ask for while signed in to the console. Work asked for in
                  Discord is not tied to an account, so it needs this on.
                </FieldDescription>
              </FieldContent>
            </Field>
            {error && <FieldError>{error}</FieldError>}
            <div className="flex justify-end">
              <Button type="submit" disabled={busy || !name.trim() || value.length < 8}>
                {busy && <Spinner />}
                {existing ? `Replace ${existing.name}` : 'Add secret'}
              </Button>
            </div>
          </FieldGroup>
        </form>
      </div>
    </Panel>
  );
};
