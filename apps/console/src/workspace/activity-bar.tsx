/** The strip of icons that picks which side panel is shown. */
import { useQuery } from '@rocicorp/zero/react';
import {
  Bot,
  FolderTree,
  Gauge,
  MessagesSquare,
  Moon,
  RotateCcw,
  Sun,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { toggleTheme, useDark } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { queries } from '@/zero/queries';
import { useWorkspace, type Activity } from './store.ts';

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

export const ActivityBar = ({
  activity,
  horizontal = false,
}: {
  activity: Activity | null;
  /** Along the bottom of a narrow window instead of down the left of a wide one. */
  horizontal?: boolean;
}) => {
  const { show, reset } = useWorkspace();
  const dark = useDark();
  const [live] = useQuery(queries.sessions.live());
  const [agents] = useQuery(queries.agents());
  const counts: Partial<Record<Activity, number>> = {
    sessions: live.length,
    agents: agents.filter((a) => a.status !== 'idle').length,
  };
  return (
    <nav
      aria-label="Panels"
      className={cn(
        'bg-muted/40 flex shrink-0 items-center gap-1 p-1',
        horizontal ? 'border-t' : 'w-12 flex-col border-r',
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
          <Icon />
          <Count n={counts[id] ?? 0} />
        </BarButton>
      ))}
      <div className="flex-1" />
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
    </nav>
  );
};
