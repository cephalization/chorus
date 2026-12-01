/**
 * One text file being edited: the editor, a bar that says whether there is anything to save,
 * and a view of the edits as a diff. Saving sends the write time the file was read at, so a
 * file that an agent wrote in the meantime is not overwritten: the person is shown that
 * instead. The editor is the diff library's own, which brings a highlighter, so pages load
 * this module lazily.
 */
import { Editor } from '@pierre/diffs/edit';
import { EditProvider, File as CodeFile, MultiFileDiff } from '@pierre/diffs/react';
import type { EditorFactory } from '@pierre/diffs/react';
import { useEffect, useRef, useState } from 'react';
import { ToneBadge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ChangedOnDisk, saveFile, type FileContent, type FileInfo } from '@/lib/files';
import { useDark } from '@/lib/theme';

const THEMES = { dark: 'pierre-dark', light: 'pierre-light' } as const;

const createEditor: EditorFactory<undefined, undefined> = (type, options, key) =>
  new Editor(type, options, key);

export const FileEditor = ({
  based,
  disk,
  onSaved,
  onClose,
}: {
  /** The file as it was read when editing began. */
  based: FileContent;
  /** The file as it is on disk now, when that is known: a newer one is pointed out. */
  disk?: FileContent | undefined;
  onSaved: (written: FileInfo, content: string) => void;
  /** Editing ended without a save. */
  onClose: () => void;
}) => {
  const dark = useDark();
  const draft = useRef(based.content);
  const [dirty, setDirty] = useState(false);
  const [view, setView] = useState<'edit' | 'edits' | 'disk'>('edit');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [refused, setRefused] = useState(false);
  const moved =
    refused || (disk !== undefined && Math.round(disk.mtime) !== Math.round(based.mtime));
  const options = {
    theme: THEMES,
    themeType: dark ? 'dark' : 'light',
    overflow: 'wrap',
    disableFileHeader: true,
  } as const;
  const name = based.path.endsWith('.jsonl') ? `${based.path}.json` : based.path;

  const save = async () => {
    if (saving || !dirty) return;
    setSaving(true);
    setError(undefined);
    try {
      onSaved(await saveFile(based.path, draft.current, based.mtime), draft.current);
    } catch (e) {
      if (e instanceof ChangedOnDisk) setRefused(true);
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  };
  const latest = useRef(save);
  latest.current = save;
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Ctrl or Command with S saves, as in any editor, instead of the browser's "save page".
    const element = frame.current;
    if (!element) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void latest.current();
      }
    };
    element.addEventListener('keydown', onKey, true);
    return () => element.removeEventListener('keydown', onKey, true);
  }, []);

  return (
    <div ref={frame} className="flex h-full min-h-0 flex-col">
      <div className="bg-muted/40 flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b px-4 py-1.5 max-[480px]:px-3">
        <span className="text-sm font-medium">Editing</span>
        {moved ? (
          <ToneBadge tone="warn">changed on disk since you started</ToneBadge>
        ) : (
          <ToneBadge tone={dirty ? 'live' : 'muted'}>
            {dirty ? 'unsaved changes' : 'no changes yet'}
          </ToneBadge>
        )}
        {/* One group, so that in a narrow tab the controls wrap together, to the right. */}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <Tabs value={view} onValueChange={(next) => setView(next as typeof view)}>
            <TabsList>
              <TabsTrigger value="edit">Edit</TabsTrigger>
              <TabsTrigger value="edits" disabled={!dirty}>
                Your edits
              </TabsTrigger>
              {moved && disk && <TabsTrigger value="disk">On disk now</TabsTrigger>}
            </TabsList>
          </Tabs>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
            {dirty ? 'Discard' : 'Close'}
          </Button>
          <Button size="sm" onClick={() => void save()} disabled={!dirty || saving || moved}>
            {saving && <Spinner />}
            Save
          </Button>
        </div>
      </div>
      {(error || moved) && (
        <p className="text-warn shrink-0 border-b px-4 py-2 text-sm max-[480px]:px-3">
          {moved
            ? 'This file was written again after you started editing, so saving would overwrite that. Look at "On disk now", copy what you need from "Your edits", then discard and edit the newer file.'
            : error}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        {view === 'edits' ? (
          <MultiFileDiff
            oldFile={{ name, contents: based.content }}
            newFile={{ name, contents: draft.current }}
            options={{ ...options, diffStyle: 'unified' }}
          />
        ) : view === 'disk' && disk ? (
          <MultiFileDiff
            oldFile={{ name, contents: based.content }}
            newFile={{ name, contents: disk.content }}
            options={{ ...options, diffStyle: 'unified' }}
          />
        ) : (
          <EditProvider createEditor={createEditor}>
            <CodeFile
              file={{ name, contents: based.content }}
              options={options}
              edit
              // The draft and its undo history are kept while another view is shown.
              editStateKey={`${based.path}@${Math.round(based.mtime)}`}
              onEditChange={(event) => {
                draft.current = event.file.contents;
                setDirty(draft.current !== based.content);
              }}
              onEditComplete={() => 'accept'}
            />
          </EditProvider>
        )}
      </div>
    </div>
  );
};
