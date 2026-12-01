/**
 * The workspace as a tree and a viewer. Both bring a syntax highlighter with them, so pages
 * load this module lazily.
 */
import { File as CodeFile, MultiFileDiff } from '@pierre/diffs/react';
import type { GitStatusEntry } from '@pierre/trees';
import { FileTree as PierreTree, useFileTree } from '@pierre/trees/react';
import { FileQuestion, FolderTree, Pencil, Trash2, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import { AddFile } from '@/components/add-file';
import { Blank } from '@/components/blank';
import { FileEditor } from '@/components/file-editor';
import { Frame, PaneHeader } from '@/components/layout';
import { AgentMarkdown } from '@/components/markdown';
import { PageFrame, isPage } from '@/components/page-frame';
import { ToneBadge } from '@/components/status';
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
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  UPLOAD_FOLDER,
  deleteFile,
  expandedWithin,
  inRepository,
  listUnder,
  joinPath,
  putFile,
  readFile,
  useFiles,
  type FileContent,
  type FileInfo,
  mediaKind,
  rawUrl,
} from '@/lib/files';
import { bytes } from '@/lib/format';
import { useDark } from '@/lib/theme';
import { Ago } from '@/lib/time';
import { cn } from '@/lib/utils';

const THEMES = { dark: 'pierre-dark', light: 'pierre-light' } as const;

/** The tree draws in a shadow root; these variables are its styling surface. */
const treeStyle = {
  '--trees-bg-override': 'transparent',
  '--trees-fg-override': 'var(--foreground)',
  '--trees-fg-muted-override': 'var(--muted-foreground)',
  '--trees-border-color-override': 'var(--border)',
  '--trees-accent-override': 'var(--primary)',
  '--trees-theme-list-hover-bg': 'var(--accent)',
  '--trees-theme-list-active-selection-bg': 'color-mix(in oklab, var(--primary) 16%, transparent)',
  '--trees-theme-list-active-selection-fg': 'var(--foreground)',
  '--trees-theme-input-bg': 'var(--muted)',
  '--trees-theme-input-border': 'var(--border)',
  '--trees-theme-focus-ring': 'var(--ring)',
  '--trees-font-family-override': 'var(--font-sans)',
  '--trees-font-size-override': '13px',
} as CSSProperties;

export const Tree = ({
  paths,
  selected,
  onOpen,
  onExpand,
  status,
  search = true,
  budget = 60,
}: {
  /** Files, and directories listed without their contents (those end in a slash). */
  paths: readonly string[];
  selected?: string | undefined;
  onOpen: (path: string) => void;
  /** A directory listed without its contents was picked: fetch them. */
  onExpand?: ((directory: string) => void) | undefined;
  /** How git sees some of the files (added, modified, …), marked on their rows. */
  status?: readonly GitStatusEntry[] | undefined;
  search?: boolean;
  /** About how many rows to show open at first. */
  budget?: number;
}) => {
  const latest = useRef(paths);
  const handlers = useRef({ onOpen, onExpand });
  handlers.current = { onOpen, onExpand };
  /** Directories whose contents were asked for, to show open once they arrive. */
  const awaited = useRef(new Set<string>());
  const { model } = useFileTree({
    paths,
    search,
    density: 'compact',
    icons: 'standard',
    initialExpansion: 'closed',
    initialExpandedPaths: expandedWithin(paths, budget, selected),
    ...(status ? { gitStatus: status } : {}),
    ...(selected ? { initialSelectedPaths: [selected] } : {}),
    onSelectionChange: (picked) => {
      const path = picked[0];
      if (!path || !latest.current.includes(path)) return;
      if (!path.endsWith('/')) return handlers.current.onOpen(path);
      awaited.current.add(path);
      handlers.current.onExpand?.(path);
    },
  });
  const key = paths.join('\n');
  useEffect(() => {
    // The hook reads its options once. Later listings are applied as the files that came and
    // went, which leaves what the person opened and closed as it was.
    const before = new Set(latest.current);
    const after = new Set(paths);
    const added = paths.filter((p) => !before.has(p));
    const removed = latest.current.filter((p) => !after.has(p));
    latest.current = paths;
    if (!added.length && !removed.length) return;
    const fetched = [...awaited.current].filter((dir) => added.some((p) => p.startsWith(dir)));
    for (const dir of fetched) awaited.current.delete(dir);
    if (added.length + removed.length > 400 && !fetched.length) {
      // A repository arrived or left: start again from a tree that fits.
      return model.resetPaths(paths, {
        initialExpandedPaths: expandedWithin(paths, budget, selected),
      });
    }
    model.batch([
      ...removed.map((path) => ({ type: 'remove', path }) as const),
      ...added.map((path) => ({ type: 'add', path }) as const),
    ]);
    for (const dir of fetched) {
      const item = model.getItem(dir);
      if (item && 'expand' in item) item.expand();
    }
  }, [key]);
  const statusKey = status?.map((entry) => `${entry.path}:${entry.status}`).join('\n');
  useEffect(() => {
    if (status) model.setGitStatus(status);
  }, [statusKey]);
  return <PierreTree model={model} className="h-full" style={treeStyle} />;
};

/**
 * Every file in the workspace, with a button to add more. Files dropped on the pane from the
 * computer are uploaded into the upload folder.
 */
export const FilesPane = ({
  selected,
  onOpen,
}: {
  selected?: string | undefined;
  onOpen: (path: string) => void;
}) => {
  const { files, home, version } = useFiles();
  /** Contents of the closed directories that were opened here, by directory. */
  const [inside, setInside] = useState<Readonly<Record<string, FileInfo[]>>>({});
  const opened = Object.keys(inside).join('\n');
  const expand = (directory: string) => {
    if (directory in inside) return;
    listUnder(directory).then(
      (found) => setInside((all) => ({ ...all, [directory]: found })),
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    );
  };
  useEffect(() => {
    // What was opened is read again when the workspace changes.
    let stale = false;
    for (const directory of opened ? opened.split('\n') : []) {
      void listUnder(directory).then(
        (found) => !stale && setInside((all) => ({ ...all, [directory]: found })),
        () => {},
      );
    }
    return () => {
      stale = true;
    };
  }, [version]);
  const paths = useMemo(() => {
    const all = new Set((files ?? []).map((f) => f.path));
    for (const [directory, found] of Object.entries(inside)) {
      // A directory that is no longer listed (deleted, or its parent was) takes its contents along.
      if (all.has(directory)) for (const f of found) all.add(f.path);
    }
    return [...all].sort();
  }, [files, inside]);
  const listed = (files ?? []).filter((f) => !f.collapsed);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string>();

  const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');
  const drop = async (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    setOver(false);
    setError(undefined);
    try {
      let last = '';
      for (const file of event.dataTransfer.files) {
        last = (await putFile(joinPath(UPLOAD_FOLDER, file.name), file)).path;
      }
      if (last) onOpen(last);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Frame
      onDragOver={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => void drop(event)}
      className="relative"
    >
      <PaneHeader
        title={
          files
            ? `${listed.length} files · ${bytes(listed.reduce((n, f) => n + f.size, 0))}`
            : (home ?? 'Loading…')
        }
      >
        <AddFile onAdded={onOpen} />
      </PaneHeader>
      {error && <p className="text-stop border-b px-4 py-2 text-sm">{error}</p>}
      <div className="min-h-0 flex-1">
        {files?.length ? (
          <Tree paths={paths} selected={selected} onOpen={onOpen} onExpand={expand} />
        ) : (
          <p className="text-muted-foreground p-4 text-sm">
            {files ? 'The workspace is empty.' : 'Loading…'}
          </p>
        )}
      </div>
      <div
        className={cn(
          'bg-background/90 border-primary pointer-events-none absolute inset-0 hidden flex-col items-center justify-center gap-2 border-2 border-dashed text-sm',
          over && 'flex',
        )}
      >
        <Upload className="text-primary size-5" />
        Drop to add to <code className="font-mono">/{UPLOAD_FOLDER}</code>
      </div>
    </Frame>
  );
};

const Delete = ({ path, onDeleted }: { path: string; onDeleted?: (() => void) | undefined }) => {
  const [error, setError] = useState<string>();
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="icon" className="size-7" aria-label="Delete file">
          <Trash2 />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this file?</AlertDialogTitle>
          <AlertDialogDescription>
            <code className="font-mono">/{path}</code> is removed from the workspace for you and for
            the agents. This cannot be undone.
            {error && <span className="text-stop mt-2 block">{error}</span>}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={(event) => {
              event.preventDefault();
              deleteFile(path).then(
                () => onDeleted?.(),
                (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
              );
            }}
          >
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

type View = 'rendered' | 'file' | 'changes';

/** One file, fetched again whenever the workspace changes. */
export const FileViewer = ({
  path,
  onDeleted,
}: {
  path: string;
  onDeleted?: (() => void) | undefined;
}) => {
  const dark = useDark();
  const { version } = useFiles();
  const [file, setFile] = useState<FileContent>();
  const [missing, setMissing] = useState(false);
  /** What the file held when it was opened, to show what changed since. */
  const opened = useRef<string | undefined>(undefined);
  // Markdown and generated pages open drawn; their source is one click away.
  const drawn = path.endsWith('.md') || isPage(path);
  const [view, setView] = useState<View>(drawn ? 'rendered' : 'file');
  /** The file as it was read when the person began editing it. */
  const [editing, setEditing] = useState<FileContent>();

  useEffect(() => {
    let stale = false;
    readFile(path)
      .then((next) => {
        if (stale) return;
        opened.current ??= next.content;
        setFile(next);
        setMissing(false);
      })
      .catch(() => !stale && setMissing(true));
    return () => {
      stale = true;
    };
  }, [path, version]);

  if (missing) return <Blank icon={FolderTree} title="This file is gone" className="h-full" />;
  if (!file) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }
  const changed = opened.current !== undefined && opened.current !== file.content;
  const media = mediaKind(file.path);
  // The version changes when the file is written again, so the picture or sound is reloaded.
  const source = `${rawUrl(file.path)}&v=${Math.round(file.mtime)}`;
  const shown = view === 'changes' && !changed ? 'file' : view;
  // The conversations are the runtime's record, and a repository's files are edited from the
  // session working on them.
  const repository = inRepository(file.path);
  const editable =
    !file.binary && !file.truncated && !repository && !file.path.startsWith('conversations/');
  const options = {
    theme: THEMES,
    themeType: dark ? 'dark' : 'light',
    overflow: 'wrap',
    disableFileHeader: true,
  } as const;

  return (
    <Frame>
      <PaneHeader
        title={<span className="font-mono">/{file.path}</span>}
        description={
          <>
            {bytes(file.size)} · written <Ago t={file.mtime} />
          </>
        }
      >
        {file.truncated && <ToneBadge tone="warn">first 512 KB</ToneBadge>}
        {changed && !editing && <ToneBadge tone="live">changed since you opened it</ToneBadge>}
        {repository && !file.binary && (
          <ToneBadge
            tone="muted"
            className="hidden @md:inline-flex"
            title="A file of a repository is edited from the Changes tab of the session working on it, which knows the checkout and branch in use."
          >
            read-only here
          </ToneBadge>
        )}
        {editable && !editing && (
          <Button variant="outline" size="sm" onClick={() => setEditing(file)}>
            <Pencil />
            <span className="sr-only @md:not-sr-only">Edit</span>
          </Button>
        )}
        {!file.binary && !editing && (
          <Tabs value={shown} onValueChange={(next) => setView(next as View)}>
            <TabsList>
              {drawn && (
                <TabsTrigger value="rendered">{isPage(path) ? 'Page' : 'Rendered'}</TabsTrigger>
              )}
              <TabsTrigger value="file">Source</TabsTrigger>
              <TabsTrigger value="changes" disabled={!changed}>
                Changes
              </TabsTrigger>
            </TabsList>
          </Tabs>
        )}
        {!file.path.startsWith('conversations/') && !editing && (
          <Delete path={file.path} onDeleted={onDeleted} />
        )}
      </PaneHeader>
      {editing ? (
        <div className="min-h-0 flex-1">
          <FileEditor
            based={editing}
            disk={file}
            onClose={() => setEditing(undefined)}
            onSaved={(_, content) => {
              // The person's own save is not "changed since you opened it".
              opened.current = content;
              setFile({ ...file, content });
              setEditing(undefined);
            }}
          />
        </div>
      ) : (
        <div
          className={cn(
            'min-h-0 flex-1',
            shown === 'rendered' && isPage(file.path) ? 'overflow-hidden' : 'overflow-auto',
          )}
        >
          {file.binary && media ? (
            <div className="flex min-h-full items-center justify-center p-6">
              {media === 'image' ? (
                <img src={source} alt={file.path} className="max-w-full rounded-md border" />
              ) : media === 'audio' ? (
                <audio src={source} controls preload="metadata" className="w-full max-w-xl" />
              ) : (
                <video
                  src={source}
                  controls
                  preload="metadata"
                  className="max-h-full max-w-full rounded-md border"
                />
              )}
            </div>
          ) : file.binary ? (
            <Blank icon={FileQuestion} title="Not a text file" className="h-full">
              <p>Its contents are not shown. Agents can still read it from their shell.</p>
              <Button variant="outline" size="sm" asChild>
                <a href={rawUrl(file.path)} download>
                  Download
                </a>
              </Button>
            </Blank>
          ) : shown === 'rendered' && isPage(file.path) ? (
            <PageFrame path={file.path} version={Math.round(file.mtime)} />
          ) : shown === 'rendered' ? (
            <div className="mx-auto max-w-3xl p-6">
              <AgentMarkdown text={file.content} />
            </div>
          ) : shown === 'changes' ? (
            <MultiFileDiff
              oldFile={{ name: file.path, contents: opened.current ?? '' }}
              newFile={{ name: file.path, contents: file.content }}
              options={{ ...options, diffStyle: 'unified' }}
            />
          ) : (
            <CodeFile
              file={{
                name: file.path.endsWith('.jsonl') ? `${file.path}.json` : file.path,
                contents: file.content,
              }}
              options={options}
            />
          )}
        </div>
      )}
    </Frame>
  );
};
