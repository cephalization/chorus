import { FilePlus } from 'lucide-react';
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { UPLOAD_FOLDER, joinPath, putFile } from '@/lib/files';

type Mode = 'upload' | 'write';

/**
 * Put files into the workspace: picked from this computer, or typed in. What is typed here goes
 * to the file and nowhere else, which is how a token reaches the agents without being said in
 * a session.
 */
export const AddFile = ({ onAdded }: { onAdded?: (path: string) => void }) => {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>('upload');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => {
      const value = form.get(name);
      return typeof value === 'string' ? value : '';
    };
    const folder = text('folder').trim() || UPLOAD_FOLDER;
    const picked = form.getAll('files').filter((f): f is File => f instanceof File && !!f.name);
    const items: ReadonlyArray<readonly [string, Blob | string]> =
      mode === 'upload'
        ? picked.map((file) => [joinPath(folder, file.name), file] as const)
        : text('name').trim()
          ? [[joinPath(folder, text('name').trim()), text('content')] as const]
          : [];
    if (!items.length) {
      return setError(mode === 'upload' ? 'Choose at least one file.' : 'Give the file a name.');
    }
    setBusy(true);
    setError(undefined);
    try {
      let last = '';
      for (const [path, content] of items) last = (await putFile(path, content)).path;
      setOpen(false);
      onAdded?.(last);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setError(undefined);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <FilePlus />
          Add file
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-6">
          <DialogHeader>
            <DialogTitle>Add a file to the workspace</DialogTitle>
            <DialogDescription>
              Agents read the workspace from their shell. A file added here is not written into any
              transcript. A file with the same path is replaced.
            </DialogDescription>
          </DialogHeader>
          <Tabs value={mode} onValueChange={(next) => setMode(next as Mode)} className="gap-6">
            <TabsList>
              <TabsTrigger value="upload">Upload</TabsTrigger>
              <TabsTrigger value="write">Type or paste</TabsTrigger>
            </TabsList>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="add-file-folder">Folder</FieldLabel>
                <Input
                  id="add-file-folder"
                  name="folder"
                  defaultValue={UPLOAD_FOLDER}
                  className="font-mono"
                  spellCheck={false}
                />
                <FieldDescription>
                  Relative to the workspace. Agents see <code>files</code> as <code>/files</code>.
                </FieldDescription>
              </Field>
              <TabsContent value="upload" asChild>
                <Field>
                  <FieldLabel htmlFor="add-file-files">Files</FieldLabel>
                  <Input id="add-file-files" name="files" type="file" multiple />
                  <FieldDescription>Up to 10 MB each.</FieldDescription>
                </Field>
              </TabsContent>
              <TabsContent value="write" asChild>
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="add-file-name">Name</FieldLabel>
                    <Input
                      id="add-file-name"
                      name="name"
                      placeholder="github-token"
                      className="font-mono"
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="add-file-content">Contents</FieldLabel>
                    <Textarea
                      id="add-file-content"
                      name="content"
                      rows={6}
                      className="max-h-64 font-mono text-xs"
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </Field>
                </FieldGroup>
              </TabsContent>
              {error && <FieldError>{error}</FieldError>}
            </FieldGroup>
          </Tabs>
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {busy && <Spinner />}
              Add
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
