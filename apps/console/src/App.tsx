import {
  Bot,
  Filter,
  FolderTree,
  LayoutDashboard,
  MessagesSquare,
  Moon,
  Server,
  Sun,
  type LucideIcon,
} from 'lucide-react';
import { Dot, Empty } from '@/components/common';
import { Button } from '@/components/ui/button';
import { TooltipProvider } from '@/components/ui/tooltip';
import { href, useNow, useOps, useRoute, useTheme } from '@/lib/store';
import { cn } from '@/lib/utils';
import { Agents } from '@/pages/agents';
import { Files } from '@/pages/files';
import { Gates } from '@/pages/gates';
import { Overview } from '@/pages/overview';
import { Sessions } from '@/pages/sessions';
import { System } from '@/pages/system';

const NAV: ReadonlyArray<{ id: string; label: string; icon: LucideIcon }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'sessions', label: 'Sessions', icon: MessagesSquare },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'gates', label: 'Gates', icon: Filter },
  { id: 'files', label: 'Files', icon: FolderTree },
  { id: 'system', label: 'System', icon: Server },
];

const Logo = () => (
  <span className="bg-primary/15 text-primary flex size-7 items-center justify-center rounded-lg">
    <svg
      viewBox="0 0 16 16"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden
    >
      <path d="M3.5 6.5v3M8 3.5v9M12.5 5.5v5" />
    </svg>
  </span>
);

export const App = () => {
  const { state, connection } = useOps();
  const [page = 'overview', ...rest] = useRoute();
  const now = useNow();
  const { dark, toggle } = useTheme();
  const live = state
    ? Object.values(state.sessions).filter((s) => s.endedAt === undefined).length
    : 0;
  const busy = state ? Object.values(state.agents).filter((a) => a.status !== 'idle').length : 0;
  const counts: Record<string, number> = { sessions: live, agents: busy };

  return (
    <TooltipProvider delayDuration={150}>
      <div className="flex h-screen overflow-hidden">
        <nav className="bg-sidebar flex w-52 shrink-0 flex-col border-r" aria-label="Main">
          <div className="flex h-14 items-center gap-2.5 border-b px-4">
            <Logo />
            <div className="min-w-0 leading-tight">
              <div className="truncate text-sm font-semibold">{state?.info.agent ?? 'Teno'}</div>
              <div className="text-muted-foreground text-[11px]">Console</div>
            </div>
          </div>
          <div className="flex-1 space-y-0.5 p-2">
            {NAV.map(({ id, label, icon: Icon }) => (
              <a
                key={id}
                href={href(id)}
                aria-current={page === id ? 'page' : undefined}
                className={cn(
                  'text-muted-foreground hover:bg-accent hover:text-foreground flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                  page === id && 'bg-accent text-foreground',
                )}
              >
                <Icon className="size-4" />
                {label}
                {counts[id] ? (
                  <span className="bg-live/15 text-live tnum ml-auto rounded px-1.5 text-[11px]">
                    {counts[id]}
                  </span>
                ) : null}
              </a>
            ))}
          </div>
          <div className="flex items-center gap-2 border-t p-3">
            <Dot
              tone={connection === 'live' ? 'live' : connection === 'down' ? 'stop' : 'warn'}
              pulse={connection !== 'live'}
            />
            <span className="text-muted-foreground text-xs">
              {connection === 'live'
                ? 'Connected'
                : connection === 'down'
                  ? 'Reconnecting…'
                  : 'Connecting…'}
            </span>
            <Button
              variant="ghost"
              size="icon"
              className="ml-auto size-7"
              onClick={toggle}
              aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {dark ? <Sun /> : <Moon />}
            </Button>
          </div>
        </nav>

        <main className="flex min-w-0 flex-1 flex-col overflow-y-auto">
          {!state ? (
            <Empty
              icon={Server}
              title={
                connection === 'down' ? 'Cannot reach the runtime' : 'Connecting to the runtime…'
              }
              className="flex-1"
            >
              {connection === 'down' &&
                'The console reads from teno’s operations API. Check that the teno container is running with OPS_PORT set; this page reconnects by itself.'}
            </Empty>
          ) : page === 'sessions' ? (
            <Sessions state={state} now={now} selected={rest[0]} />
          ) : page === 'agents' ? (
            <Agents state={state} selected={rest[0]} />
          ) : page === 'gates' ? (
            <Gates state={state} />
          ) : page === 'files' ? (
            <Files state={state} now={now} selected={rest.length ? rest.join('/') : undefined} />
          ) : page === 'system' ? (
            <System state={state} now={now} />
          ) : (
            <Overview state={state} now={now} />
          )}
        </main>
      </div>
    </TooltipProvider>
  );
};
