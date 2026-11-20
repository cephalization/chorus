import { File as CodeFile, MultiFileDiff } from '@pierre/diffs/react';
import { FileTree, useFileTree } from '@pierre/trees/react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { FolderTree } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Blank } from '@/components/blank';
import { Frame, PaneHeader } from '@/components/layout';
import { AgentMarkdown } from '@/components/markdown';
import { ToneBadge } from '@/components/status';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { bytes } from '@/lib/format';
import { useDark } from '@/lib/theme';
import { Ago } from '@/lib/time';
import { useRuntime } from '@/zero/hooks';

type FileInfo = { path: string; size: number; mtime: number };
type FileContent = FileInfo & { content: string; truncated: boolean };

const getJson = async <A,>(url: string): Promise<A> => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return (await res.json()) as A;
};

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

const Tree = ({ paths, selected }: { paths: readonly string[]; selected?: string | undefined }) => {
  const navigate = useNavigate();
  const latest = useRef(paths);
  const { model } = useFileTree({
    paths,
    search: true,
    density: 'compact',
    icons: 'standard',
    initialExpansion: 'open',
    ...(selected ? { initialSelectedPaths: [selected] } : {}),
    onSelectionChange: (picked) => {
      const path = picked[0];
      // Directories are implied by the paths; only files open.
      if (path && latest.current.includes(path)) {
        void navigate({ to: '/files/$', params: { _splat: path } });
      }
    },
  });
  const key = paths.join('\n');
  useEffect(() => {
    // The hook reads its options once; later listings go through the model.
    if (latest.current !== paths) model.resetPaths(paths);
    latest.current = paths;
  }, [key]);
  return <FileTree model={model} className="h-full" style={treeStyle} />;
};

type View = 'rendered' | 'file' | 'changes';

const Viewer = ({ path, version }: { path: string; version: number }) => {
  const dark = useDark();
  const [file, setFile] = useState<FileContent>();
  const [missing, setMissing] = useState(false);
  /** What the file held when it was opened, to show what the agents changed since. */
  const opened = useRef<string | undefined>(undefined);
  const [view, setView] = useState<View>(path.endsWith('.md') ? 'rendered' : 'file');

  useEffect(() => {
    let stale = false;
    getJson<FileContent>(`/api/file?path=${encodeURIComponent(path)}`)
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
  const shown = view === 'changes' && !changed ? 'file' : view;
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
        {changed && <ToneBadge tone="live">changed since you opened it</ToneBadge>}
        <Tabs value={shown} onValueChange={(next) => setView(next as View)}>
          <TabsList>
            {path.endsWith('.md') && <TabsTrigger value="rendered">Rendered</TabsTrigger>}
            <TabsTrigger value="file">Source</TabsTrigger>
            <TabsTrigger value="changes" disabled={!changed}>
              Changes
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </PaneHeader>
      <div className="min-h-0 flex-1 overflow-auto">
        {shown === 'rendered' ? (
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
    </Frame>
  );
};

export const Files = () => {
  const { _splat: selected } = useParams({ strict: false });
  const runtime = useRuntime();
  const version = runtime?.fsVersion ?? 0;
  const [files, setFiles] = useState<FileInfo[]>();
  useEffect(() => {
    getJson<FileInfo[]>('/api/files')
      .then(setFiles)
      .catch(() => setFiles((current) => current ?? []));
  }, [version]);

  return (
    <ResizablePanelGroup orientation="horizontal">
      <ResizablePanel defaultSize="18rem" minSize="12rem" maxSize="32rem">
        <Frame>
          <PaneHeader
            title="Workspace"
            description={
              files
                ? `${files.length} files · ${bytes(files.reduce((n, f) => n + f.size, 0))}`
                : (runtime?.home ?? 'Loading…')
            }
          />
          <div className="min-h-0 flex-1">
            {files?.length ? (
              <Tree paths={files.map((f) => f.path)} selected={selected || undefined} />
            ) : (
              <p className="text-muted-foreground p-4 text-sm">
                {files ? 'The workspace is empty.' : 'Loading…'}
              </p>
            )}
          </div>
        </Frame>
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel minSize="20rem">
        {selected ? (
          <Viewer key={selected} path={selected} version={version} />
        ) : (
          <Blank icon={FolderTree} title="Pick a file" className="h-full">
            Transcripts are in <code className="font-mono">/conversations</code> as JSONL, agent
            notes in <code className="font-mono">/notes</code>. The tree updates when a file
            changes.
          </Blank>
        )}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
};
