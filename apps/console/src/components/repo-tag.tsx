import { useQuery } from '@rocicorp/zero/react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { at } from '@/lib/base';
import { queries } from '@/zero/queries';
import type { Session } from '@/zero/schema';

/** Set, change or (with an empty `repo`) remove the GitHub repository a session is about. */
export const setSessionRepo = async (sessionId: string, repo: string): Promise<void> => {
  const res = await fetch(at('/api/session-repo'), {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, repo }),
  });
  if (res.ok) return;
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  throw new Error(body.error ?? `Could not set the repository (HTTP ${res.status}).`);
};

/** Repositories other recent sessions were about, most recent first. */
export const useRecentRepos = (except?: string | null) => {
  const [sessions] = useQuery(queries.sessions.recent());
  return useMemo(() => {
    const seen = new Set<string>();
    for (const s of sessions) if (s.repo && s.repo !== except) seen.add(s.repo);
    return [...seen].slice(0, 5);
  }, [sessions, except]);
};

/** The repositories of recent sessions, as buttons that fill in the field. */
export const RecentRepos = ({
  repos,
  onPick,
}: {
  repos: ReadonlyArray<string>;
  onPick: (repo: string) => void;
}) =>
  repos.length ? (
    <div className="flex flex-wrap gap-1.5">
      {repos.map((repo) => (
        <Button
          key={repo}
          type="button"
          variant="outline"
          size="sm"
          className="h-7 font-mono text-xs"
          onClick={() => onPick(repo)}
        >
          {repo}
        </Button>
      ))}
    </div>
  ) : null;

/**
 * A form to set, change or remove the repository a session is about, opened from the menu in
 * the session's header. The agents are told the repository at the start of each of their turns.
 */
export const RepoDialog = ({
  session,
  open,
  onOpenChange,
}: {
  session: Session;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const recent = useRecentRepos(session.repo);
  useEffect(() => {
    if (!open) return;
    setValue(session.repo ?? '');
    setError(undefined);
  }, [open]);

  const save = async (repo: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await setSessionRepo(session.id, repo);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void save(value.trim());
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Repository</DialogTitle>
          <DialogDescription>
            The agents work in this repository unless someone names another one.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-3">
          <Field>
            <FieldLabel htmlFor={`repo-${session.id}`}>GitHub repository</FieldLabel>
            <Input
              id={`repo-${session.id}`}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder="owner/name"
              className="font-mono"
              autoComplete="off"
              spellCheck={false}
            />
            {error && <FieldError>{error}</FieldError>}
          </Field>
          <RecentRepos repos={recent} onPick={setValue} />
          <div className="flex justify-end gap-2">
            {session.repo && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => void save('')}
              >
                Remove
              </Button>
            )}
            <Button
              type="submit"
              size="sm"
              disabled={busy || value.trim() === (session.repo ?? '')}
            >
              {busy && <Spinner />}
              Save
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};
