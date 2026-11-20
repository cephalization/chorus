import { useQuery } from '@rocicorp/zero/react';
import { Link, useLocation } from '@tanstack/react-router';
import {
  AudioLines,
  Bot,
  ListFilter,
  FolderTree,
  LayoutDashboard,
  MessagesSquare,
  Server,
  type LucideIcon,
} from 'lucide-react';
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from '@/components/ui/sidebar';
import { useRuntime } from '@/zero/hooks';
import { queries } from '@/zero/queries';

const NAV: ReadonlyArray<{ to: string; label: string; icon: LucideIcon }> = [
  { to: '/', label: 'Overview', icon: LayoutDashboard },
  { to: '/sessions', label: 'Sessions', icon: MessagesSquare },
  { to: '/agents', label: 'Agents', icon: Bot },
  { to: '/classifier', label: 'Classifier', icon: ListFilter },
  { to: '/files', label: 'Files', icon: FolderTree },
  { to: '/system', label: 'System', icon: Server },
];

export const AppSidebar = () => {
  const { pathname } = useLocation();
  const runtime = useRuntime();
  const [live] = useQuery(queries.sessions.live());
  const [agents] = useQuery(queries.agents());
  const badges: Record<string, number> = {
    '/sessions': live.length,
    '/agents': agents.filter((a) => a.status !== 'idle').length,
  };
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link to="/">
                <span className="bg-primary/15 text-primary flex aspect-square size-8 items-center justify-center rounded-lg">
                  <AudioLines className="size-4" />
                </span>
                <span className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-semibold">{runtime?.agent ?? 'Teno'}</span>
                  <span className="text-muted-foreground truncate text-xs">Console</span>
                </span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Operations</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {NAV.map(({ to, label, icon: Icon }) => (
                <SidebarMenuItem key={to}>
                  <SidebarMenuButton
                    asChild
                    tooltip={label}
                    isActive={to === '/' ? pathname === '/' : pathname.startsWith(to)}
                  >
                    <Link to={to}>
                      <Icon />
                      <span>{label}</span>
                    </Link>
                  </SidebarMenuButton>
                  {badges[to] ? (
                    <SidebarMenuBadge className="text-live">{badges[to]}</SidebarMenuBadge>
                  ) : null}
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarRail />
    </Sidebar>
  );
};
