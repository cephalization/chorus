import { useConnectionState } from '@rocicorp/zero/react';
import { Moon, Sun } from 'lucide-react';
import type { ReactNode } from 'react';
import { Dot, ToneBadge, type Tone } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { toggleTheme, useDark } from '@/lib/theme';
import { useNow } from '@/lib/time';
import { useRuntime } from '@/zero/hooks';

/** Two things can be down: the sync connection to this browser, and the runtime itself. */
const Health = () => {
  const connection = useConnectionState();
  const runtime = useRuntime();
  const now = useNow(5000);
  const synced = connection.name === 'connected';
  const stale = runtime ? now - runtime.heartbeatAt > 15_000 : false;
  const [tone, label, detail]: [Tone, string, string] = !synced
    ? connection.name === 'connecting' || connection.name === 'initializing'
      ? ['warn', 'Connecting', 'Opening the sync connection. Cached data is shown meanwhile.']
      : [
          'stop',
          'Offline',
          `The sync connection is ${connection.name}. Showing the last data received.`,
        ]
    : !runtime
      ? ['warn', 'No runtime yet', 'Connected. The database has no runtime row yet.']
      : stale
        ? [
            'stop',
            'Runtime down',
            'No heartbeat from the runtime for 15 seconds. Showing the last recorded data.',
          ]
        : ['live', 'Live', 'Connected. The runtime heartbeat is current.'];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <ToneBadge tone={tone} className="gap-1.5">
          <Dot tone={tone} pulse={tone !== 'live'} />
          {label}
        </ToneBadge>
      </TooltipTrigger>
      <TooltipContent side="bottom">{detail}</TooltipContent>
    </Tooltip>
  );
};

export const SiteHeader = ({ title, children }: { title: ReactNode; children?: ReactNode }) => {
  const dark = useDark();
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
      <SidebarTrigger className="-ml-1" />
      <Separator orientation="vertical" className="mr-2 data-[orientation=vertical]:h-4" />
      <h1 className="truncate text-sm font-medium">{title}</h1>
      <div className="ml-auto flex items-center gap-2">
        {children}
        <Health />
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          onClick={toggleTheme}
          aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          {dark ? <Sun /> : <Moon />}
        </Button>
      </div>
    </header>
  );
};
