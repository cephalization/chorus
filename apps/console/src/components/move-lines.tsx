/** The bar shown while lines are being chosen: where they go, and the button that moves them. */
import { useQuery } from '@rocicorp/zero/react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { moveLines } from '@/lib/sessions';
import { sessionTitle } from '@/panes/session';
import { queries } from '@/zero/queries';

const NEW = '(new)';

export const MoveBar = ({
  from,
  ts,
  onDone,
}: {
  from: string;
  /** The times of the chosen lines. */
  ts: ReadonlyArray<number>;
  onDone: (to?: string) => void;
}) => {
  const [sessions] = useQuery(queries.sessions.open());
  const [to, setTo] = useState<string>();
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const ready = ts.length > 0 && (to === NEW ? title.trim().length > 0 : to !== undefined);
  const move = () => {
    if (!ready || !to) return;
    setBusy(true);
    setError(undefined);
    moveLines(from, to === NEW ? { title: title.trim() } : { sessionId: to }, ts).then(
      (moved) => {
        setBusy(false);
        onDone(moved.to);
      },
      (e: unknown) => {
        setBusy(false);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
  };
  return (
    <div className="bg-muted/40 flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2 text-sm">
      <span className="text-muted-foreground">
        {ts.length} {ts.length === 1 ? 'line' : 'lines'} chosen. Move to
      </span>
      <Select value={to} onValueChange={setTo}>
        <SelectTrigger size="sm" className="w-56">
          <SelectValue placeholder="a session…" />
        </SelectTrigger>
        <SelectContent>
          {sessions
            .filter((session) => session.id !== from)
            .map((session) => (
              <SelectItem key={session.id} value={session.id}>
                {sessionTitle(session)}
              </SelectItem>
            ))}
          <SelectSeparator />
          <SelectItem value={NEW}>A new session…</SelectItem>
        </SelectContent>
      </Select>
      {to === NEW && (
        <Input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Name of the new session"
          maxLength={60}
          className="h-8 w-56"
          aria-label="Name of the new session"
        />
      )}
      <Button size="sm" disabled={!ready || busy} onClick={move}>
        {busy && <Spinner />}
        Move
      </Button>
      <Button size="sm" variant="ghost" onClick={() => onDone()}>
        Cancel
      </Button>
      {error && <span className="text-stop basis-full text-xs">{error}</span>}
    </div>
  );
};
