import { File as CodeFile, MultiFileDiff } from '@pierre/diffs/react';
import { FileTree, useFileTree } from '@pierre/trees/react';
import { Markdown } from '@pierre/words/react';
import type { OpsState } from '@teno/ops/state';
import { FolderTree, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Empty, PageHeader } from '@/components/common';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ago, bytes } from '@/lib/format';
import { getJson, href, useTheme } from '@/lib/store';

type FileInfo = { path: string; size: number; mtime: number };
type FileContent = FileInfo & { content: string; truncated: boolean };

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
  '--trees-font-size-override': '12.5px',
} as CSSProperties;

const Tree = ({ paths, selected }: { paths: readonly string[]; selected?: string }) => {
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
      if (path && latest.current.includes(path)) location.hash = href('files', ...path.split('/'));
    },
  });
  const latest = useRef(paths);
  const key = paths.join('\n');
  useEffect(() => {
    // The hook reads its options once; later listings go through the model.
    if (latest.current !== paths) model.resetPaths(paths);
    latest.current = paths;
  }, [key]);
  return <FileTree model={model} className="h-full" style={treeStyle} />;
};

const Viewer = ({
  path,
  version,
  dark,
  now,
}: {
  path: string;
  version: number;
  dark: boolean;
  now: number;
}) => {
  const [file, setFile] = useState<FileContent>();
  const [missing, setMissing] = useState(false);
  /** What the file held when it was opened, to show what the agents changed since. */
  const opened = useRef<string | undefined>(undefined);
  const [view, setView] = useState<'file' | 'rendered' | 'changes'>('file');

  useEffect(() => {
    opened.current = undefined;
    setFile(undefined);
    setView(path.endsWith('.md') ? 'rendered' : 'file');
  }, [path]);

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

  if (missing) return <Empty icon={FolderTree} title="This file is gone" className="flex-1" />;
  if (!file) return <Empty icon={RefreshCw} title="Loading…" className="flex-1" />;
  const changed = opened.current !== undefined && opened.current !== file.content;
  const options = {
    theme: THEMES,
    themeType: dark ? 'dark' : 'light',
    overflow: 'wrap',
    disableFileHeader: true,
  } as const;
  const shown = view === 'changes' && !changed ? 'file' : view;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-11 flex-wrap items-center gap-2 border-b px-4 py-1.5">
        <span className="truncate font-mono text-xs">/{file.path}</span>
        <span className="text-muted-foreground tnum text-[11px]">
          {bytes(file.size)} · written {ago(file.mtime, now)}
        </span>
        {file.truncated && <Badge variant="warn">first 512 KB</Badge>}
        {changed && <Badge variant="live">changed since you opened it</Badge>}
        <Tabs value={shown} onValueChange={(v) => setView(v as typeof view)} className="ml-auto">
          <TabsList>
            {path.endsWith('.md') && <TabsTrigger value="rendered">Rendered</TabsTrigger>}
            <TabsTrigger value="file">Source</TabsTrigger>
            <TabsTrigger value="changes" disabled={!changed}>
              Changes
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {shown === 'rendered' ? (
          <div className="prose-agent mx-auto max-w-3xl p-6">
            <Markdown mode="static">{file.content}</Markdown>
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
    </div>
  );
};

export const Files = ({
  state,
  now,
  selected,
}: {
  state: OpsState;
  now: number;
  selected?: string;
}) => {
  const { dark } = useTheme();
  const [files, setFiles] = useState<FileInfo[]>();
  useEffect(() => {
    getJson<FileInfo[]>('/api/files')
      .then(setFiles)
      .catch(() => setFiles([]));
  }, [state.fsVersion]);

  return (
    <>
      <PageHeader title="Files" description={`The workspace the agents share: ${state.info.home}`}>
        {files && (
          <span className="text-muted-foreground tnum text-xs">
            {files.length} files · {bytes(files.reduce((n, f) => n + f.size, 0))}
          </span>
        )}
      </PageHeader>
      <div className="flex min-h-0 flex-1">
        <aside className="w-72 shrink-0 border-r">
          {files?.length ? (
            <Tree paths={files.map((f) => f.path)} selected={selected} />
          ) : (
            <p className="text-muted-foreground p-4 text-xs">
              {files ? 'The workspace is empty.' : 'Loading…'}
            </p>
          )}
        </aside>
        {selected ? (
          <Viewer path={selected} version={state.fsVersion} dark={dark} now={now} />
        ) : (
          <Empty icon={FolderTree} title="Pick a file" className="flex-1">
            Conversations land in <code className="font-mono">/conversations</code> as JSONL. Agents
            keep their notes in <code className="font-mono">/notes</code>. The tree updates as they
            write.
          </Empty>
        )}
      </div>
    </>
  );
};
