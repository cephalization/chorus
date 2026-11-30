import { Plus } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { RecentRepos, setSessionRepo, useRecentRepos } from '@/components/repo-tag';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { createSession, unlockAudio } from '@/lib/room';
import { useWorkspace } from '@/workspace/store';

/** The form that creates a session in the browser and joins it. Opened from outside. */
export const NewSessionDialog = ({
  open,
  onOpenChange: setOpen,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const { open: openTab } = useWorkspace();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [repo, setRepo] = useState('');
  const recent = useRecentRepos();

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Audio may only start from a click; this is the click.
    unlockAudio();
    const form = new FormData(event.currentTarget);
    const field = (name: string) => {
      const value = form.get(name);
      return typeof value === 'string' ? value.trim() : '';
    };
    const room = field('room');
    setBusy(true);
    setError(undefined);
    try {
      const { sessionId } = await createSession(room || repo.trim() || 'Console room');
      setOpen(false);
      openTab({ kind: 'session', id: sessionId });
      // The session exists either way; a repository that was refused can be set from its header.
      if (repo.trim()) await setSessionRepo(sessionId, repo.trim()).catch(() => undefined);
      setRepo('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-6">
          <DialogHeader>
            <DialogTitle>New session</DialogTitle>
            <DialogDescription>
              A room for typing and talking. Typed lines go through the same pipeline as speech,
              without transcription. Anyone signed in can open it and join its voice call.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="new-session-room">Room name</FieldLabel>
              <Input id="new-session-room" name="room" placeholder="Console room" maxLength={60} />
            </Field>
            <Field>
              <FieldLabel htmlFor="new-session-repo">GitHub repository</FieldLabel>
              <Input
                id="new-session-repo"
                value={repo}
                onChange={(event) => setRepo(event.target.value)}
                placeholder="owner/name"
                className="font-mono"
                autoComplete="off"
                spellCheck={false}
              />
              <FieldDescription>
                Optional. The agents work in this repository unless someone names another one. It
                can be set or changed later from the session.
              </FieldDescription>
              <RecentRepos repos={recent} onPick={setRepo} />
            </Field>
            {error && <FieldError>{error}</FieldError>}
          </FieldGroup>
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {busy && <Spinner />}
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

/** A button that opens the form. */
export const NewSession = ({ variant = 'outline' }: { variant?: 'outline' | 'default' }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={variant} size="sm" onClick={() => setOpen(true)}>
        <Plus />
        New session
      </Button>
      <NewSessionDialog open={open} onOpenChange={setOpen} />
    </>
  );
};
