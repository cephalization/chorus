import { useQuery } from '@rocicorp/zero/react';
import { FolderGit2 } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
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
 * The session's repository in its header: shows `owner/name`, and opens a form to set, change
 * or remove it. The agents are told the repository at the start of each of their turns.
 */
export const RepoTag = ({ session }: { session: Session }) => {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const recent = useRecentRepos(session.repo);

  const save = async (repo: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await setSessionRepo(session.id, repo);
      setOpen(false);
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
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setValue(session.repo ?? '');
          setError(undefined);
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={session.repo ? 'max-w-56 font-mono text-xs' : 'text-muted-foreground'}
          title={session.repo ? `Repository: ${session.repo}` : 'Set the repository'}
        >
          <FolderGit2 />
          <span className={session.repo ? 'hidden truncate @md:inline' : 'sr-only @xl:not-sr-only'}>
            {session.repo ?? 'Repository'}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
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
            <FieldDescription>
              The agents work in this repository unless someone names another one.
            </FieldDescription>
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
      </PopoverContent>
    </Popover>
  );
};
