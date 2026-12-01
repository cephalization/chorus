/**
 * What a session's worker has changed: the files that differ from where the branch left the
 * repository's default branch, as a tree, and one of them as a diff. Lines of the diff can be
 * commented on; the comments are kept in this browser and sent together as one typed line in
 * the session. A file can be edited here too, in the checkout the worker is using.
 */
import { MultiFileDiff } from '@pierre/diffs/react';
import type { DiffLineAnnotation, SelectedLineRange } from '@pierre/diffs/react';
import { useQuery } from '@rocicorp/zero/react';
import {
  ArrowLeft,
  FileDiff,
  FileQuestion,
  MessageSquarePlus,
  Pencil,
  Send,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Blank } from '@/components/blank';
import { FileEditor } from '@/components/file-editor';
import { Tree } from '@/components/files';
import { Frame, PaneHeader } from '@/components/layout';
import { ToneBadge, type Tone } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import {
  loadComments,
  noteEdited,
  readBase,
  reviewLine,
  storeComments,
  useChanges,
  type BaseFile,
  type ChangedFile,
  type Changes,
  type Comment,
} from '@/lib/changes';
import { readFile, type FileContent } from '@/lib/files';
import { sayOnce } from '@/lib/room';
import { useDark } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { sessionTitle } from '@/panes/session';
import { useWorkspace } from '@/workspace/store';
import { useRuntime } from '@/zero/hooks';
import { queries } from '@/zero/queries';

const THEMES = { dark: 'pierre-dark', light: 'pierre-light' } as const;

const STATUS_TONE: Record<ChangedFile['status'], Tone> = {
  added: 'live',
  untracked: 'live',
  modified: 'info',
  renamed: 'info',
  deleted: 'stop',
};
const STATUS_NAME: Record<ChangedFile['status'], string> = {
  added: 'added',
  untracked: 'new, not yet added to git',
  modified: 'modified',
  renamed: 'renamed',
  deleted: 'deleted',
};

/** A comment that was made, or the one being written. */
type Mark = { readonly kind: 'comment'; readonly id: string } | { readonly kind: 'draft' };

type Selection = { side: 'deletions' | 'additions'; start: number; end: number };

const selectionOf = (range: SelectedLineRange): Selection => ({
  side: range.endSide ?? range.side ?? 'additions',
  start: Math.min(range.start, range.end),
  end: Math.max(range.start, range.end),
});

const Draft = ({ onAdd, onCancel }: { onAdd: (text: string) => void; onCancel: () => void }) => {
  const [text, setText] = useState('');
  const add = () => text.trim() && onAdd(text.trim());
  return (
    <div className="bg-background m-2 flex max-w-2xl flex-col gap-2 rounded-md border p-2 font-sans">
      <Textarea
        autoFocus
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) add();
          if (event.key === 'Escape') onCancel();
        }}
        placeholder="What should change here?"
        aria-label="Comment on these lines"
        className="min-h-16 text-sm"
      />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" onClick={add} disabled={!text.trim()}>
          Add comment
        </Button>
      </div>
    </div>
  );
};

const Remark = ({ comment, onRemove }: { comment: Comment; onRemove: () => void }) => (
  <div className="bg-background m-2 flex max-w-2xl items-start gap-2 rounded-md border p-2 font-sans text-sm">
    <div className="min-w-0 flex-1">
      <div className="text-muted-foreground text-xs">
        Your comment on{' '}
        {comment.start === comment.end
          ? `line ${comment.start}`
          : `lines ${comment.start}-${comment.end}`}
        , not sent yet
      </div>
      <p className="break-words whitespace-pre-wrap">{comment.text}</p>
    </div>
    <Button
      variant="ghost"
      size="icon"
      className="size-7 shrink-0"
      aria-label="Remove this comment"
      onClick={onRemove}
    >
      <X />
    </Button>
  </div>
);

/** One changed file: its diff with comments, or its editor. */
const ChangedFileView = ({
  sessionId,
  changes,
  file,
  version,
  comments,
  onComment,
  onRemove,
  onBack,
}: {
  sessionId: string;
  changes: Changes;
  file: ChangedFile;
  version: number;
  comments: ReadonlyArray<Comment>;
  onComment: (comment: Omit<Comment, 'id'>) => void;
  onRemove: (id: string) => void;
  onBack: () => void;
}) => {
  const dark = useDark();
  const [before, setBefore] = useState<BaseFile>();
  const [after, setAfter] = useState<FileContent | null>();
  const [failed, setFailed] = useState<string>();
  const [pending, setPending] = useState<Selection>();
  const [editing, setEditing] = useState<FileContent>();
  const full = changes.root ? `${changes.root}/${file.path}` : undefined;

  useEffect(() => {
    let stale = false;
    const was =
      file.status === 'added' || file.status === 'untracked' || !changes.base
        ? Promise.resolve<BaseFile>({ content: null, binary: false, truncated: false })
        : readBase(sessionId, changes.base, file.from ?? file.path);
    const now =
      file.status === 'deleted' || !full ? Promise.resolve(null) : readFile(full).catch(() => null);
    Promise.all([was, now]).then(
      ([a, b]) => {
        if (stale) return;
        setBefore(a);
        setAfter(b);
        setFailed(undefined);
      },
      (e: unknown) => !stale && setFailed(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      stale = true;
    };
  }, [sessionId, changes.base, full, file.path, file.status, file.from, version]);

  const annotations = useMemo<DiffLineAnnotation<Mark>[]>(
    () => [
      ...comments.map((c) => ({
        side: c.side,
        lineNumber: c.end,
        metadata: { kind: 'comment', id: c.id } as const,
      })),
      ...(pending
        ? [{ side: pending.side, lineNumber: pending.end, metadata: { kind: 'draft' } as const }]
        : []),
    ],
    [comments, pending],
  );

  const loaded = before !== undefined && after !== undefined;
  const binary = before?.binary || after?.binary;
  const truncated = before?.truncated || after?.truncated;
  const editable = full !== undefined && after != null && !after.binary && !after.truncated;
  const quoteOf = (at: Selection) =>
    ((at.side === 'deletions' ? before?.content : after?.content) ?? '')
      .split('\n')
      [at.start - 1]?.trim()
      .slice(0, 80) ?? '';

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex min-h-10 shrink-0 items-center gap-2 border-b px-3 py-1">
        <Button
          variant="ghost"
          size="icon"
          className="size-8 shrink-0 @2xl:hidden"
          aria-label="Back to the changed files"
          onClick={onBack}
        >
          <ArrowLeft />
        </Button>
        <span className="min-w-0 flex-1 truncate font-mono text-xs" title={file.path}>
          {file.from ? `${file.from} → ` : ''}
          {file.path}
        </span>
        <ToneBadge tone={STATUS_TONE[file.status]} className="shrink-0">
          {STATUS_NAME[file.status]}
        </ToneBadge>
        {truncated && <ToneBadge tone="warn">first 512 KB</ToneBadge>}
        {editable && !editing && (
          <Button variant="outline" size="sm" onClick={() => after && setEditing(after)}>
            <Pencil />
            <span className="sr-only @md:not-sr-only">Edit</span>
          </Button>
        )}
      </div>
      {editing ? (
        <div className="min-h-0 flex-1">
          <FileEditor
            based={editing}
            disk={after ?? undefined}
            onClose={() => setEditing(undefined)}
            onSaved={(_, content) => {
              setAfter({ ...editing, content });
              setEditing(undefined);
              // The session's transcript says who edited what, and its worker is told.
              void noteEdited(sessionId, file.path).catch(() => undefined);
            }}
          />
        </div>
      ) : failed ? (
        <Blank icon={FileQuestion} title="This file could not be read" className="h-full">
          {failed}
        </Blank>
      ) : !loaded ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner />
        </div>
      ) : binary ? (
        <Blank icon={FileQuestion} title="Not a text file" className="h-full">
          Its contents are not shown as a diff.
        </Blank>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <MultiFileDiff<Mark>
            oldFile={{ name: file.from ?? file.path, contents: before.content ?? '' }}
            newFile={{ name: file.path, contents: after?.content ?? '' }}
            options={{
              theme: THEMES,
              themeType: dark ? 'dark' : 'light',
              overflow: 'wrap',
              disableFileHeader: true,
              diffStyle: 'unified',
              enableLineSelection: true,
              enableGutterUtility: true,
              onGutterUtilityClick: (range) => setPending(selectionOf(range)),
              onLineSelectionEnd: (range) => range && setPending(selectionOf(range)),
            }}
            selectedLines={
              pending ? { start: pending.start, end: pending.end, side: pending.side } : null
            }
            lineAnnotations={annotations}
            renderAnnotation={(annotation) => {
              const mark = annotation.metadata;
              if (mark.kind === 'draft') {
                return (
                  <Draft
                    onCancel={() => setPending(undefined)}
                    onAdd={(text) => {
                      if (!pending) return;
                      onComment({ path: file.path, ...pending, text, quote: quoteOf(pending) });
                      setPending(undefined);
                    }}
                  />
                );
              }
              const comment = comments.find((c) => c.id === mark.id);
              return comment ? (
                <Remark comment={comment} onRemove={() => onRemove(comment.id)} />
              ) : null;
            }}
          />
        </div>
      )}
    </div>
  );
};

export const ChangesPane = ({ id }: { id: string }) => {
  const { open } = useWorkspace();
  const runtime = useRuntime();
  const [session] = useQuery(queries.sessions.byId({ id }));
  const { changes, error, version } = useChanges(id);
  const [picked, setPicked] = useState<string>();
  /** In a narrow tab the list and the file take turns; this says which is showing. */
  const [reading, setReading] = useState(false);
  const [comments, setComments] = useState<Comment[]>(() => loadComments(id));
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string>();
  useEffect(() => storeComments(id, comments), [id, comments]);

  const files = changes?.files ?? [];
  const file = files.find((f) => f.path === picked) ?? files[0];
  const paths = useMemo(() => files.map((f) => f.path), [files]);
  const status = useMemo(() => files.map((f) => ({ path: f.path, status: f.status })), [files]);
  const title = session ? sessionTitle(session) : 'Session';

  const send = async () => {
    if (!comments.length || sending) return;
    setSending(true);
    setProblem(undefined);
    const sent = await sayOnce(
      id,
      reviewLine(runtime?.agent ?? 'Agent', changes?.branch ?? null, comments),
    );
    setSending(false);
    if (!sent) return setProblem('The comments could not be sent: the session did not answer.');
    setComments([]);
    // The line that was typed, and what comes of it, are in the session.
    open({ kind: 'session', id });
  };

  if (!changes) {
    return (
      <Blank icon={FileDiff} title={error ? 'No changes to show' : 'Loading…'} className="h-full">
        {error
          ? `${error.charAt(0).toUpperCase()}${error.slice(1)}. Changes appear here once a worker has run a command in a git checkout for this session.`
          : null}
      </Blank>
    );
  }
  return (
    <div className="@container h-full">
      <Frame>
        <PaneHeader
          title={`Changes: ${title}`}
          description={
            <>
              {changes.branch ?? 'no branch'} · {files.length}{' '}
              {files.length === 1 ? 'file' : 'files'}
              {changes.against ? ` changed since it left ${changes.against}` : ' changed'} ·{' '}
              <span className="font-mono">{changes.dir.replace(/^\/data(?=\/)/, '')}</span>
            </>
          }
        >
          {comments.length > 0 && (
            <>
              <Button
                variant="ghost"
                size="sm"
                className="hidden @2xl:inline-flex"
                onClick={() => setComments([])}
                disabled={sending}
              >
                Discard comments
              </Button>
              <Button size="sm" onClick={() => void send()} disabled={sending}>
                {sending ? <Spinner /> : <Send />}
                Send {comments.length} {comments.length === 1 ? 'comment' : 'comments'}
              </Button>
            </>
          )}
        </PaneHeader>
        {problem && <p className="text-stop shrink-0 border-b px-4 py-2 text-sm">{problem}</p>}
        {changes.more ? (
          <p className="text-muted-foreground shrink-0 border-b px-4 py-2 text-sm">
            {changes.more} more changed files are not listed.
          </p>
        ) : null}
        {!file ? (
          <Blank icon={FileDiff} title="Nothing has changed" className="flex-1">
            {changes.against
              ? `This checkout has the same files as ${changes.against}.`
              : 'This checkout has no default branch to compare with.'}
          </Blank>
        ) : (
          <div className="flex min-h-0 flex-1">
            <div
              className={cn(
                'w-64 shrink-0 border-r @max-2xl:w-full @max-2xl:border-r-0',
                reading && '@max-2xl:hidden',
              )}
            >
              <Tree
                paths={paths}
                status={status}
                selected={file.path}
                search={false}
                budget={400}
                onOpen={(path) => {
                  setPicked(path);
                  setReading(true);
                }}
              />
            </div>
            <div className={cn('min-w-0 flex-1', !reading && '@max-2xl:hidden')}>
              <ChangedFileView
                key={file.path}
                sessionId={id}
                changes={changes}
                file={file}
                version={version}
                comments={comments.filter((c) => c.path === file.path)}
                onComment={(comment) =>
                  setComments((all) => [...all, { ...comment, id: crypto.randomUUID() }])
                }
                onRemove={(commentId) =>
                  setComments((all) => all.filter((c) => c.id !== commentId))
                }
                onBack={() => setReading(false)}
              />
            </div>
          </div>
        )}
        {comments.length === 0 && file && (
          <p className="text-muted-foreground flex shrink-0 items-center gap-2 border-t px-4 py-1.5 text-xs">
            <MessageSquarePlus className="size-3.5 shrink-0" />
            Select lines by their numbers to comment on them. Comments are sent to the session
            together.
          </p>
        )}
      </Frame>
    </div>
  );
};
