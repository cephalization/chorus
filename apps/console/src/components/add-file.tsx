import { FilePlus, TriangleAlert } from 'lucide-react';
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
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { LooksLikeCredential, UPLOAD_FOLDER, joinPath, putFile } from '@/lib/files';
import { useWorkspace } from '@/workspace/store';

type Mode = 'upload' | 'write';

/**
 * Put files into the workspace: picked from this computer, or typed in. A file that looks like
 * a credential is not written at first: the person is told who could read it and pointed to
 * the secrets, and can still add it as a file.
 */
export const AddFile = ({ onAdded }: { onAdded?: (path: string) => void }) => {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>('upload');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  /** Set when the runtime held a file back because it looks like a credential. */
  const [credential, setCredential] = useState<string>();
  const { open: openTab } = useWorkspace();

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
      for (const [path, content] of items) {
        last = (await putFile(path, content, credential !== undefined)).path;
      }
      setOpen(false);
      setCredential(undefined);
      onAdded?.(last);
    } catch (e) {
      if (e instanceof LooksLikeCredential) setCredential(e.reason);
      else setError(e instanceof Error ? e.message : String(e));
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
        setCredential(undefined);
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
              Agents read the workspace from their shell, and everyone signed in can open it. A file
              with the same path is replaced. Tokens and keys go in Settings, as secrets.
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
                      placeholder="notes.md"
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
              {credential && (
                <Alert>
                  <TriangleAlert />
                  <AlertTitle>This looks like {credential}</AlertTitle>
                  <AlertDescription>
                    A file here can be opened by everyone signed in and read by every agent. A
                    secret is kept encrypted, is never shown again, and reaches only the commands
                    that name it. Nothing has been written yet.
                  </AlertDescription>
                </Alert>
              )}
            </FieldGroup>
          </Tabs>
          <DialogFooter>
            {credential && (
              <Button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setCredential(undefined);
                  openTab({ kind: 'settings' });
                }}
              >
                Add it as a secret in Settings
              </Button>
            )}
            <Button type="submit" variant={credential ? 'outline' : 'default'} disabled={busy}>
              {busy && <Spinner />}
              {credential ? 'Add as a file anyway' : 'Add'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
