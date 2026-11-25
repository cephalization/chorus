/** The strip of icons that picks which side panel is shown. */
import { useQuery } from '@rocicorp/zero/react';
import {
  Bot,
  Ellipsis,
  FolderTree,
  Gauge,
  LogOut,
  MessagesSquare,
  Moon,
  RotateCcw,
  Settings,
  SquareTerminal,
  Sun,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { dropAllDatabases } from '@rocicorp/zero';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { auth, useUser } from '@/lib/auth';
import { at } from '@/lib/base';
import { initials } from '@/lib/format';
import { toggleTheme, useDark } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { queries } from '@/zero/queries';
import { useFocus, useWorkspace, type Activity } from './store.ts';

const ACTIVITIES: ReadonlyArray<{ id: Activity; label: string; icon: LucideIcon }> = [
  { id: 'sessions', label: 'Sessions', icon: MessagesSquare },
  { id: 'files', label: 'Files', icon: FolderTree },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'monitor', label: 'Monitor', icon: Gauge },
];

const BarButton = ({
  label,
  active,
  horizontal,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  horizontal: boolean;
  onClick: () => void;
  children: ReactNode;
}) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <button
        type="button"
        aria-label={label}
        aria-pressed={active}
        onClick={onClick}
        className={cn(
          'text-muted-foreground hover:text-foreground relative flex size-10 shrink-0 items-center justify-center rounded-md outline-none [&_svg]:size-5',
          // Along the bottom of a phone the buttons share the width, and are a finger tall.
          horizontal && 'h-11 w-auto min-w-11 flex-1',
          'focus-visible:ring-ring focus-visible:ring-1',
          active && 'bg-accent text-foreground',
        )}
      >
        {children}
      </button>
    </TooltipTrigger>
    <TooltipContent side={horizontal ? 'top' : 'right'}>{label}</TooltipContent>
  </Tooltip>
);

const Count = ({ n }: { n: number }) =>
  n ? (
    <span className="bg-live text-background absolute top-1 right-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 text-[10px] leading-none font-medium tabular-nums">
      {n}
    </span>
  ) : null;

/** Signing out also removes this browser's synced copy of the data. */
const signOut = async () => {
  await auth.signOut();
  await dropAllDatabases().catch(() => {});
  location.assign(at('/'));
};

/** The signed-in person: their settings, and the way out. */
const Account = ({ horizontal }: { horizontal: boolean }) => {
  const user = useUser();
  const { open } = useWorkspace();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Account: ${user.name}`}
          className="focus-visible:ring-ring flex size-10 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-1"
        >
          <Avatar className="size-7">
            <AvatarFallback className="text-xs">{initials(user.name)}</AvatarFallback>
          </Avatar>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side={horizontal ? 'top' : 'right'} align="end" className="w-56">
        <DropdownMenuLabel>
          <div className="truncate">{user.name}</div>
          <div className="text-muted-foreground truncate text-xs font-normal">{user.email}</div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => open({ kind: 'settings' })}>
          <Settings />
          Settings
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void signOut()}>
          <LogOut />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export const ActivityBar = ({
  activity,
  horizontal = false,
}: {
  activity: Activity | null;
  /** Along the bottom of a narrow window instead of down the left of a wide one. */
  horizontal?: boolean;
}) => {
  const { show, reset, open } = useWorkspace();
  const user = useUser();
  // A new terminal starts in the repository of the session in view.
  const focus = useFocus();
  const [focused] = useQuery(queries.sessions.byId({ id: focus.sessionId ?? '' }));
  const repo = focused?.repo ?? undefined;
  const dark = useDark();
  const [live] = useQuery(queries.sessions.live());
  const [agents] = useQuery(queries.agents());
  const newTerminal = () =>
    open({
      kind: 'terminal',
      id: crypto.randomUUID().slice(0, 8),
      // Where the workers keep this session's repository, when it has one.
      ...(repo ? { cwd: `/work/repos/${repo.split('/')[1]}` } : {}),
    });
  const counts: Partial<Record<Activity, number>> = {
    sessions: live.length,
    agents: agents.filter((a) => a.status !== 'idle').length,
  };
  return (
    <nav
      aria-label="Panels"
      className={cn(
        'bg-muted/40 flex shrink-0 items-center gap-1 p-1',
        horizontal ? 'border-t px-2' : 'w-12 flex-col border-r',
      )}
    >
      {ACTIVITIES.map(({ id, label, icon: Icon }) => (
        <BarButton
          key={id}
          label={label}
          active={activity === id}
          horizontal={horizontal}
          onClick={() => show(id)}
        >
          {/* The count sits on the icon, however wide the button is. */}
          <span className="relative flex size-10 items-center justify-center">
            <Icon />
            <Count n={counts[id] ?? 0} />
          </span>
        </BarButton>
      ))}
      {horizontal ? (
        // On a phone the less-used buttons are behind one menu, so the panels keep the width.
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="More: terminal, theme, settings, account"
              className="text-muted-foreground hover:text-foreground focus-visible:ring-ring flex h-11 min-w-11 flex-1 items-center justify-center rounded-md outline-none focus-visible:ring-1 [&_svg]:size-5"
            >
              <Ellipsis />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="end" className="w-60">
            <DropdownMenuLabel>
              <div className="truncate">{user.name}</div>
              <div className="text-muted-foreground truncate text-xs font-normal">{user.email}</div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {user.owner && (
              <DropdownMenuItem onSelect={newTerminal}>
                <SquareTerminal />
                New terminal{repo ? ` in ${repo.split('/')[1]}` : ''}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => open({ kind: 'settings' })}>
              <Settings />
              Settings
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={toggleTheme}>
              {dark ? <Sun /> : <Moon />}
              {dark ? 'Light theme' : 'Dark theme'}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={reset}>
              <RotateCcw />
              Reset the tabs
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void signOut()}>
              <LogOut />
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <>
          <div className="flex-1" />
          {user.owner && (
            <BarButton
              label={
                repo
                  ? `New terminal in the sandbox, in ${repo.split('/')[1]}`
                  : 'New terminal in the sandbox'
              }
              horizontal={horizontal}
              onClick={newTerminal}
            >
              <SquareTerminal />
            </BarButton>
          )}
          <BarButton label="Reset the tab layout" horizontal={horizontal} onClick={reset}>
            <RotateCcw />
          </BarButton>
          <BarButton
            label={dark ? 'Switch to the light theme' : 'Switch to the dark theme'}
            horizontal={horizontal}
            onClick={toggleTheme}
          >
            {dark ? <Sun /> : <Moon />}
          </BarButton>
          <BarButton
            label="Settings: models, your account, people"
            horizontal={horizontal}
            onClick={() => open({ kind: 'settings' })}
          >
            <Settings />
          </BarButton>
          <Account horizontal={horizontal} />
        </>
      )}
    </nav>
  );
};
