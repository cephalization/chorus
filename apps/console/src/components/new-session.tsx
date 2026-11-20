import { useNavigate } from '@tanstack/react-router';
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
  DialogTrigger,
} from '@/components/ui/dialog';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { createSession, joinWhenOpened, setName, unlockAudio, useIdentity } from '@/lib/room';

/** Create a session in the browser and join it. */
export const NewSession = ({ variant = 'outline' }: { variant?: 'outline' | 'default' }) => {
  const navigate = useNavigate();
  const who = useIdentity();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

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
    setName(field('name'));
    setBusy(true);
    setError(undefined);
    try {
      const { sessionId } = await createSession(room || 'Console room');
      joinWhenOpened(sessionId);
      setOpen(false);
      await navigate({ to: '/sessions/$id', params: { id: sessionId } });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant={variant} size="sm">
          <Plus />
          New session
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-6">
          <DialogHeader>
            <DialogTitle>New session</DialogTitle>
            <DialogDescription>
              A room in this browser. Typed lines go through the same pipeline as speech, without
              transcription, and replies are played here as audio and shown as text.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="new-session-room">Room name</FieldLabel>
              <Input id="new-session-room" name="room" placeholder="Console room" maxLength={60} />
            </Field>
            <Field>
              <FieldLabel htmlFor="new-session-name">Your name</FieldLabel>
              <Input
                id="new-session-name"
                name="name"
                defaultValue={who.name === 'Guest' ? '' : who.name}
                placeholder="Guest"
                maxLength={40}
                autoComplete="nickname"
              />
              <FieldDescription>Shown on your lines in the transcript.</FieldDescription>
            </Field>
            {error && <FieldError>{error}</FieldError>}
          </FieldGroup>
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {busy && <Spinner />}
              Create and join
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
