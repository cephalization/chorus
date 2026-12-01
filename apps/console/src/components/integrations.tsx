import { ExternalLink, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Row, Rows, Section, Sections } from '@/components/settings-layout';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { useUser } from '@/lib/auth';
import { at, BASE } from '@/lib/base';
import { dateTime } from '@/lib/format';

/** The asker's connection to Executor, as the runtime reports it. Never a token. */
type Status =
  | { readonly enabled: false }
  | {
      readonly enabled: true;
      /** Where a browser opens Executor. */
      readonly url: string;
      readonly connected: boolean;
      readonly organization: string | null;
      readonly mode: string | null;
      readonly connectedAt: number | null;
      readonly people?: ReadonlyArray<{ id: string; name: string; connectedAt: number }>;
    };

const call = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(at(path), init);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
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

/** How the last attempt to connect ended, from the address Executor sent the browser back to. */
const OUTCOME: Record<string, string> = {
  declined: 'The connection was cancelled in Executor.',
  failed: 'Executor did not complete the connection. Try again.',
  expired: 'That attempt took too long or was started from another account. Try again.',
};
const outcome = () => {
  const found = new URLSearchParams(location.search).get('executor');
  if (!found) return undefined;
  // Shown once: a reload should not repeat it.
  const url = new URL(location.href);
  url.searchParams.delete('executor');
  history.replaceState(history.state, '', url);
  return found;
};

/**
 * Integrations are kept in Executor, which has its own sign-in. Each person connects their
 * console account to it once; after that, work they ask for can use the apps and accounts
 * they have there. The runtime holds the connection, not the browser.
 */
export const Integrations = () => {
  const user = useUser();
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [came] = useState(outcome);
  const fail = (e: unknown) => {
    setBusy(false);
    setError(e instanceof Error ? e.message : String(e));
  };
  useEffect(() => {
    call<Status>('/api/executor').then(setStatus, fail);
  }, []);

  const connect = () => {
    setBusy(true);
    setError(undefined);
    call<{ url: string }>('/api/executor/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ base: BASE }),
    }).then(({ url }) => location.assign(url), fail);
  };
  const disconnect = () => {
    setBusy(true);
    call<Status>('/api/executor', { method: 'DELETE' }).then((next) => {
      setBusy(false);
      setStatus(next);
    }, fail);
  };

  if (!status) {
    return error ? (
      <Alert variant="destructive">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    ) : (
      <Skeleton className="h-24 w-full max-w-5xl" />
    );
  }
  if (!status.enabled) {
    return (
      <Sections>
        <Section
          title="Integrations"
          description="Apps, accounts and skills for the workers, kept in Executor."
        >
          <p className="text-muted-foreground text-sm">
            This deployment has no Executor. Set EXECUTOR_URL for the runtime to turn integrations
            on.
          </p>
        </Section>
      </Sections>
    );
  }
  const others = (status.people ?? []).filter((person) => person.id !== user.id);
  return (
    <Sections>
      {(error || (came && OUTCOME[came])) && (
        <Alert variant="destructive" className="mb-6">
          <AlertDescription>{error ?? OUTCOME[came!]}</AlertDescription>
        </Alert>
      )}
      <Section
        title="Your connection"
        description={
          <>
            Work you ask for uses the apps and accounts you have in Executor. Connecting sends you
            there to approve it once; if it asks you to sign in, Continue with SSO uses your console
            account where that is set up. The runtime keeps the connection and renews it, and
            workers never see it.
          </>
        }
      >
        <Rows>
          <Row
            title={
              <>
                <span className="truncate">Executor</span>
                {status.connected ? (
                  <Badge variant="secondary">connected</Badge>
                ) : (
                  <Badge variant="outline">not connected</Badge>
                )}
              </>
            }
            description={
              status.connected
                ? `${status.organization || 'An organization'} · since ${dateTime(status.connectedAt ?? 0)}`
                : 'Workers have no integrations for work you ask for.'
            }
          >
            {status.connected ? (
              <Button variant="ghost" disabled={busy} onClick={disconnect}>
                Disconnect
              </Button>
            ) : (
              <Button disabled={busy} onClick={connect}>
                {busy && <Spinner data-icon="inline-start" />}
                Connect
              </Button>
            )}
          </Row>
        </Rows>
        {status.connected && status.mode && status.mode !== 'automatic' && (
          <Alert className="mt-4">
            <TriangleAlert />
            <AlertTitle>Calls will wait for approval</AlertTitle>
            <AlertDescription>
              This connection was made with approvals set to something other than Automatic, and
              nobody is at a worker to answer one. Disconnect, then connect again and leave
              Approvals on Automatic.
            </AlertDescription>
          </Alert>
        )}
      </Section>
      <Section
        title="Apps, accounts and skills"
        description="Added and changed in Executor itself: which services there are, the account each signs in with, who may use an app, and the skills an app ships."
      >
        <Button variant="outline" asChild>
          <a href={status.url} target="_blank" rel="noreferrer">
            Open Executor
            <ExternalLink data-icon="inline-end" />
          </a>
        </Button>
      </Section>
      {status.people && (
        <Section
          title="Who has connected"
          description="People with a console account who have not connected get no integrations for work they ask for."
        >
          {status.people.length === 0 ? (
            <p className="text-muted-foreground text-sm">Nobody yet.</p>
          ) : (
            <Rows>
              {[...status.people.filter((p) => p.id === user.id), ...others].map((person) => (
                <Row
                  key={person.id}
                  title={<span className="truncate">{person.name}</span>}
                  description={
                    <span className="tabular-nums">since {dateTime(person.connectedAt)}</span>
                  }
                />
              ))}
            </Rows>
          )}
        </Section>
      )}
    </Sections>
  );
};
