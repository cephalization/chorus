import {
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  useLocation,
} from '@tanstack/react-router';
import { TriangleAlert } from 'lucide-react';
import { AppSidebar } from '@/components/app-sidebar';
import { Blank } from '@/components/blank';
import { Button } from '@/components/ui/button';
import { SiteHeader } from '@/components/site-header';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Agents } from '@/routes/agents';
import { Classifier } from '@/routes/classifier';
import { Overview } from '@/routes/overview';
import { Sessions } from '@/routes/sessions';
import { System } from '@/routes/system';

const TITLES: Record<string, string> = {
  '': 'Overview',
  sessions: 'Sessions',
  agents: 'Agents',
  classifier: 'Classifier',
  files: 'Files',
  system: 'System',
};

/** The frame every page sits in: sidebar, header, and one scroll region the page owns. */
const Shell = () => {
  const section = useLocation({ select: (l) => l.pathname.split('/')[1] ?? '' });
  return (
    <TooltipProvider delayDuration={150}>
      <SidebarProvider className="h-svh">
        <AppSidebar />
        <SidebarInset className="min-w-0 overflow-hidden">
          <SiteHeader title={TITLES[section] ?? 'Console'} />
          <main className="min-h-0 flex-1">
            <Outlet />
          </main>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
};

const root = createRootRoute({ component: Shell });
const at = { getParentRoute: () => root };

// The file viewer brings a syntax highlighter with it; it loads when the page is opened.
const Files = lazyRouteComponent(() => import('@/routes/files'), 'Files');

const routeTree = root.addChildren([
  createRoute({ ...at, path: '/', component: Overview }),
  createRoute({ ...at, path: '/sessions', component: Sessions }),
  createRoute({ ...at, path: '/sessions/$id', component: Sessions }),
  createRoute({ ...at, path: '/agents', component: Agents }),
  createRoute({ ...at, path: '/agents/$name', component: Agents }),
  createRoute({ ...at, path: '/classifier', component: Classifier }),
  createRoute({ ...at, path: '/files/$', component: Files }),
  createRoute({ ...at, path: '/system', component: System }),
]);

export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
  // A page that throws leaves the sidebar and header standing.
  defaultErrorComponent: ({ error, reset }) => (
    <Blank icon={TriangleAlert} title="This page hit an error" className="h-full">
      {error instanceof Error ? error.message : String(error)}
      <Button variant="outline" size="sm" className="mt-4" onClick={reset}>
        Try again
      </Button>
    </Blank>
  ),
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
