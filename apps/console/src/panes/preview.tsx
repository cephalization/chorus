import { useQuery } from '@rocicorp/zero/react';
import { ExternalLink, MonitorPlay } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Blank } from '@/components/blank';
import { Frame, PaneHeader } from '@/components/layout';
import { Button } from '@/components/ui/button';
import { previewAddress, previewOf } from '@/lib/auth';
import { sessionTitle } from '@/panes/session';
import { queries } from '@/zero/queries';

/**
 * The server a worker is showing for one session, in a frame beside the conversation. Some
 * apps refuse to be drawn inside another page; the button opens the same address in a tab.
 */
export const PreviewPane = ({ id }: { id: string }) => {
  const [session] = useQuery(queries.sessions.byId({ id }));
  const [base, setBase] = useState<string>();
  useEffect(() => {
    void previewAddress().then(setBase);
  }, []);
  if (!session || session.previewPort == null || !base) {
    return (
      <Blank icon={MonitorPlay} title="Nothing is being shown" className="h-full">
        {session
          ? 'No worker is showing a server for this session now.'
          : 'This session is not recorded.'}
      </Blank>
    );
  }
  const address = previewOf(base, id);
  return (
    <Frame>
      <PaneHeader
        title={`Preview: ${sessionTitle(session)}`}
        description={`Port ${session.previewPort} in the sandbox`}
      >
        <Button variant="outline" size="sm" asChild>
          <a href={address} target="_blank" rel="noopener">
            <ExternalLink />
            Open in a tab
          </a>
        </Button>
      </PaneHeader>
      <iframe
        key={session.previewPort}
        src={address}
        title={`Preview of ${sessionTitle(session)}`}
        className="min-h-0 w-full flex-1 border-0 bg-white"
      />
    </Frame>
  );
};
