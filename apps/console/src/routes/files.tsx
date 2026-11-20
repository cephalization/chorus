import { useNavigate, useParams } from '@tanstack/react-router';
import { FolderTree } from 'lucide-react';
import { Blank } from '@/components/blank';
import { FileViewer, FilesPane } from '@/components/files';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';

export const Files = () => {
  const { _splat: selected } = useParams({ strict: false });
  const navigate = useNavigate();
  const open = (path: string) => void navigate({ to: '/files/$', params: { _splat: path } });
  return (
    <ResizablePanelGroup orientation="horizontal">
      <ResizablePanel defaultSize="18rem" minSize="12rem" maxSize="32rem">
        <FilesPane selected={selected || undefined} onOpen={open} />
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel minSize="20rem">
        {selected ? (
          <FileViewer key={selected} path={selected} onDeleted={() => open('')} />
        ) : (
          <Blank icon={FolderTree} title="Pick a file" className="h-full">
            Transcripts are in <code className="font-mono">/conversations</code> as JSONL, agent
            notes in <code className="font-mono">/notes</code>, and files you add in{' '}
            <code className="font-mono">/files</code>. The tree updates when a file changes.
          </Blank>
        )}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
};
