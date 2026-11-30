/**
 * The whole console: a bar along the top, the side panel with its four lists, and the tabbed
 * workspace. Where there is room the side panel sits beside the tabs; in a narrow window it
 * opens over them. Everything a person looks at is a tab they can move, split and close.
 */
import { MAIN_SESSION_ID } from '@chorus/host-web/protocol';
import { LayoutDashboard } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TabNode } from 'react-resizable-panels';
import { Blank } from '@/components/blank';
import { Dock, tabsOf, tabsetIdsOf, type DockHandle } from '@/components/dock';
import { Button } from '@/components/ui/button';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useLayout, useVisibleHeight } from '@/hooks/use-layout';
import { appPath, at } from '@/lib/base';
import { TabContent, TabLabel } from './content.tsx';
import { Side } from './side.tsx';
import { TopBar } from './top-bar.tsx';
import {
  WorkspaceContext,
  getFocus,
  setFocus,
  type Activity,
  type WorkspaceActions,
} from './store.ts';
import { MAIN, NARROW, WIDE, paneOfPath, pathOf, tabId, tabOf, type Pane } from './tabs.ts';

const ACTIVITY_KEY = 'chorus-side-panel';
const WIDTH_KEY = 'chorus-side-width';
const ACTIVITIES: ReadonlyArray<Activity> = ['sessions', 'files', 'agents', 'monitor'];

const saved = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const save = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage is full or blocked: the choice lasts until the page is closed.
  }
};

const Empty = ({ onOverview }: { onOverview: () => void }) => (
  <Blank icon={LayoutDashboard} title="Nothing is open here" className="h-full">
    Pick a session, a file or an agent from the panels on the left.
    <Button variant="outline" size="sm" className="mt-4" onClick={onOverview}>
      Open the overview
    </Button>
  </Blank>
);

export const Shell = () => {
  const layout = useLayout();
  /** Tabs can be split and arranged: only where there is room for more than one set. */
  const wide = layout === 'wide';
  /** The side panel sits beside the tabs; otherwise it is a sheet over them. */
  const docked = layout !== 'narrow';
  const isWide = useRef(wide);
  isWide.current = wide;
  const isDocked = useRef(docked);
  isDocked.current = docked;
  useVisibleHeight();
  const dock = useRef<DockHandle<Pane>>(null);
  const [activity, setActivity] = useState<Activity | null>(() => {
    const stored = saved(ACTIVITY_KEY);
    if (stored === 'none') return null;
    return ACTIVITIES.find((a) => a === stored) ?? 'sessions';
  });
  /** A narrow window shows the side panel over the tabs, so there it starts closed. */
  const [narrowOpen, setNarrowOpen] = useState(false);
  const shown = activity;
  /** The list shown last, for showing the side panel again after it was hidden. */
  const lastActivity = useRef<Activity>(activity ?? 'sessions');
  if (activity) lastActivity.current = activity;
  const toggleSide = useCallback(
    () =>
      setActivity((current) => {
        const next = current ? null : lastActivity.current;
        save(ACTIVITY_KEY, next ?? 'none');
        return next;
      }),
    [],
  );
  const sideWidth = useMemo(() => Number(saved(WIDTH_KEY)) || 272, []);

  /** Work out which tab and which session are in use, and put the tab in the address. */
  const sync = useCallback((prefer?: string) => {
    const handle = dock.current;
    if (!handle) return;
    const tabs = tabsOf(handle.getModel());
    const open = new Set(tabs.map(({ tab }) => tab.id));
    const active = handle.getActiveTabsetId();
    const before = getFocus();
    const wanted =
      prefer ?? tabs.find((t) => t.tabsetId === active && t.selected)?.tab.id ?? before.tabId;
    const tab = tabs.find((t) => t.tab.id === wanted)?.tab;
    let sessionId = tab?.data.kind === 'session' ? tab.data.id : before.sessionId;
    if (!sessionId || !open.has(tabId({ kind: 'session', id: sessionId }))) {
      const sessions = tabs.flatMap((t) =>
        t.tab.data.kind === 'session' ? [{ id: t.tab.data.id, selected: t.selected }] : [],
      );
      sessionId = (sessions.find((s) => s.selected) ?? sessions[0])?.id;
    }
    setFocus({ tabId: tab?.id, sessionId, open });
    if (tab) {
      const path = pathOf(tab.data);
      if (path !== appPath(location.pathname)) history.replaceState(null, '', at(path));
    }
  }, []);

  const actions: WorkspaceActions = useMemo(
    () => ({
      open: (pane, options) => {
        const handle = dock.current;
        if (!handle) return;
        const id = tabId(pane);
        const model = handle.getModel();
        const tabs = tabsOf(model);
        const existing = tabs.find(({ tab }) => tab.id === id);
        if (existing) {
          handle.expandTabset(existing.tabsetId);
          handle.selectTab(id);
        } else if (
          options?.beside &&
          isWide.current &&
          tabs.some(({ tab }) => tab.id === options.beside)
        ) {
          // Next to the tab it was opened from. Tabs of this kind already open somewhere other
          // than that tab's own tabset say where "next to it" is; otherwise its tabset is
          // split, and what is opened this way afterwards joins the new half.
          const home = tabs.find(({ tab }) => tab.id === options.beside)!.tabsetId;
          const companion = tabs.find(
            ({ tab, tabsetId }) => tab.data.kind === pane.kind && tabsetId !== home,
          )?.tabsetId;
          if (companion) {
            handle.addTab(tabOf(pane), { tabsetId: companion });
            handle.expandTabset(companion);
          } else {
            handle.addTab(tabOf(pane), { target: { region: 'right', tabsetId: home } });
          }
        } else if (
          pane.kind === 'terminal' &&
          isWide.current &&
          !tabs.some(({ tab }) => tab.data.kind === 'terminal')
        ) {
          // The first terminal goes along the bottom: with the activity tab where there is
          // one, otherwise in a new half under the middle. Later ones join it as tabs.
          const below = tabs.find(({ tab }) => tab.data.kind === 'activity')?.tabsetId;
          if (below) {
            handle.addTab(tabOf(pane), { tabsetId: below });
            handle.expandTabset(below);
          } else if (tabsetIdsOf(model).includes(MAIN)) {
            handle.addTab(tabOf(pane), { target: { region: 'bottom', tabsetId: MAIN } });
          } else {
            handle.addTab(tabOf(pane));
          }
        } else {
          // Beside tabs of the same kind, or else in the middle.
          const kin = tabs.find(({ tab }) => tab.data.kind === pane.kind)?.tabsetId;
          const tabsetId = kin ?? (tabsetIdsOf(model).includes(MAIN) ? MAIN : undefined);
          handle.addTab(tabOf(pane), tabsetId ? { tabsetId } : undefined);
          if (tabsetId) handle.expandTabset(tabsetId);
        }
        if (!isDocked.current) setNarrowOpen(false);
        sync(id);
      },
      close: (id) => {
        dock.current?.closeTab(id);
        sync();
      },
      terminal: (cwd) => {
        const handle = dock.current;
        if (!handle) return;
        const tabs = tabsOf(handle.getModel());
        // The one in view where several are open, otherwise the first.
        const existing =
          tabs.find((t) => t.tab.data.kind === 'terminal' && t.selected) ??
          tabs.find((t) => t.tab.data.kind === 'terminal');
        actions.open(
          existing?.tab.data ?? {
            kind: 'terminal',
            id: crypto.randomUUID().slice(0, 8),
            ...(cwd ? { cwd } : {}),
          },
        );
      },
      reset: () => {
        dock.current?.setModel(isWide.current ? WIDE : NARROW);
        sync();
      },
      show: (next) => {
        if (!isDocked.current) {
          setActivity(next);
          setNarrowOpen(true);
          return;
        }
        // Beside the tabs the lists are tabs of the side panel: picking one shows it.
        save(ACTIVITY_KEY, next);
        setActivity(next);
      },
    }),
    [sync],
  );

  useEffect(() => {
    // The address the console was loaded at names a tab: open it. The overview is not forced
    // open, so closing it lasts.
    const pane = paneOfPath(appPath(location.pathname));
    if (pane && pane.kind !== 'overview') return actions.open(pane);
    // Nothing asked for: people land in the main room, unless a session is already open.
    const handle = dock.current;
    const sessions = handle
      ? tabsOf(handle.getModel()).some(({ tab }) => tab.data.kind === 'session')
      : true;
    if (!sessions) actions.open({ kind: 'session', id: MAIN_SESSION_ID });
    else sync();
  }, [layout]);

  const label = useCallback((tab: TabNode<Pane>) => <TabLabel tab={tab} />, []);
  const content = useCallback((tab: TabNode<Pane>) => <TabContent tab={tab} />, []);
  const keepMounted = useCallback(
    // A session someone has joined stays connected while another tab covers it, and so does
    // a terminal, which would otherwise have to be drawn again from its recent output.
    (tab: TabNode<Pane>) => tab.data.kind === 'session' || tab.data.kind === 'terminal',
    [],
  );
  const later = useCallback(() => void requestAnimationFrame(() => sync()), [sync]);

  const workspace = (
    <div className="h-full w-full" onPointerDownCapture={later} onFocusCapture={later}>
      <Dock<Pane>
        // One set of tabs below the wide layout; its arrangement is kept per layout.
        key={layout}
        storageKey={`chorus-workspace-${layout}`}
        defaultModel={wide ? WIDE : NARROW}
        single={!wide}
        handle={dock}
        label={label}
        empty={<Empty onOverview={() => actions.open({ kind: 'overview' })} />}
        keepMounted={keepMounted}
        onChanged={sync}
      >
        {content}
      </Dock>
    </div>
  );

  return (
    <TooltipProvider delayDuration={150}>
      <WorkspaceContext.Provider value={actions}>
        {/* As tall as what is visible (the on-screen keyboard takes its share), and inside
            the parts of the screen a notch, a rounded corner or the browser's own controls
            cover. The left and right insets differ on a folding phone. */}
        <div
          className="isolate flex flex-col overflow-hidden"
          style={{
            height: 'var(--app-height, 100svh)',
            paddingTop: 'env(safe-area-inset-top)',
            paddingRight: 'env(safe-area-inset-right)',
            paddingBottom: 'env(safe-area-inset-bottom)',
            paddingLeft: 'env(safe-area-inset-left)',
          }}
        >
          {docked ? (
            <TopBar sideShown={shown !== null} onToggleSide={toggleSide} />
          ) : (
            <TopBar
              compact
              sideShown={narrowOpen}
              onToggleSide={() => {
                // The list shown last, or the sessions when none was.
                setActivity(lastActivity.current);
                setNarrowOpen((open) => !open);
              }}
            />
          )}
          <div className="flex min-h-0 flex-1">
            {docked ? (
              <ResizablePanelGroup orientation="horizontal" className="min-w-0 flex-1">
                {shown && (
                  <>
                    <ResizablePanel
                      id="side"
                      defaultSize={`${wide ? sideWidth : Math.min(sideWidth, 276)}px`}
                      minSize="232px"
                      maxSize={wide ? '560px' : '360px'}
                      onResize={(size) => {
                        if (wide) save(WIDTH_KEY, String(Math.round(size.inPixels)));
                      }}
                    >
                      <Side activity={shown} />
                    </ResizablePanel>
                    <ResizableHandle />
                  </>
                )}
                <ResizablePanel id="tabs" minSize="320px">
                  {workspace}
                </ResizablePanel>
              </ResizablePanelGroup>
            ) : (
              <div className="min-w-0 flex-1">{workspace}</div>
            )}
          </div>
        </div>
        {!docked && (
          // Not modal: the modal sheet cancels touch scrolling it cannot attribute to a scrolling
          // element inside the sheet, and the file tree scrolls inside a shadow root, where the
          // touch is reported against the tree's host element instead.
          <Sheet open={narrowOpen && activity !== null} onOpenChange={setNarrowOpen} modal={false}>
            {narrowOpen && activity !== null && (
              <div className="fade-in-0 fixed inset-0 z-40 animate-in bg-black/50" aria-hidden />
            )}
            <SheetContent
              side="left"
              showCloseButton={false}
              // Focus stays where it was: focusing the first button would show its tooltip.
              onOpenAutoFocus={(event) => event.preventDefault()}
              className="w-80 max-w-[85vw] gap-0 p-0"
            >
              <SheetTitle className="sr-only">Panel</SheetTitle>
              <SheetDescription className="sr-only">
                Pick something to open in a tab.
              </SheetDescription>
              {activity && <Side activity={activity} />}
            </SheetContent>
          </Sheet>
        )}
      </WorkspaceContext.Provider>
    </TooltipProvider>
  );
};
