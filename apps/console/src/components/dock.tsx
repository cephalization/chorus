/**
 * An arrangement of tabbed panes that a person can drag, split, resize, collapse and maximize,
 * built on the Workspace of react-resizable-panels. The arrangement is saved in this browser
 * and restored on the next visit.
 */
import { ChevronsDownUp, Maximize2, Minimize2, X } from 'lucide-react';
import { useMemo, type ReactNode, type RefObject } from 'react';
import {
  Separator,
  TabCloseButton,
  TabsetCollapseButton,
  TabsetMaximizeButton,
  Workspace,
  normalizeWorkspaceModel,
  type TabNode,
  type WorkspaceImperativeHandle,
  type WorkspaceModel,
  type WorkspaceModelInput,
  type WorkspaceNode,
} from 'react-resizable-panels';
import { cn } from '@/lib/utils';

export type DockHandle<T> = WorkspaceImperativeHandle<T>;

/** Every tab in a model, with the id of the tabset it is in. */
export const tabsOf = <T,>(model: WorkspaceModel<T>) => {
  const out: { tab: TabNode<T>; tabsetId: string; selected: boolean }[] = [];
  const take = (tabset: { id: string; selectedId?: string | undefined; tabs: TabNode<T>[] }) => {
    for (const tab of tabset.tabs) {
      out.push({ tab, tabsetId: tabset.id, selected: tab.id === tabset.selectedId });
    }
  };
  const walk = (node: WorkspaceNode<T>) => {
    if (node.type === 'tabset') take(node);
    else node.children.forEach(walk);
  };
  walk(model.root);
  (model.floating ?? []).forEach(take);
  return out;
};

/** The id of every tabset in a model, including the ones with no tabs. */
export const tabsetIdsOf = <T,>(model: WorkspaceModel<T>) => {
  const out: string[] = [];
  const walk = (node: WorkspaceNode<T>) => {
    if (node.type === 'tabset') out.push(node.id);
    else node.children.forEach(walk);
  };
  walk(model.root);
  for (const floating of model.floating ?? []) out.push(floating.id);
  return out;
};

const load = <T,>(key: string): WorkspaceModel<T> | undefined => {
  try {
    return normalizeWorkspaceModel<T>(JSON.parse(localStorage.getItem(key) ?? 'null')) ?? undefined;
  } catch {
    return undefined;
  }
};

const toolButton =
  'text-muted-foreground hover:bg-accent hover:text-foreground inline-flex size-6 items-center justify-center rounded-sm [&_svg]:size-3.5';

const classNames = {
  tabset: 'bg-background flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden',
  header:
    'bg-muted/40 flex min-h-9 shrink-0 items-stretch border-b data-[tabset-collapsed]:border-b-0',
  tabList: 'flex min-w-0 flex-1 items-stretch overflow-hidden',
  tab: cn(
    'text-muted-foreground hover:text-foreground flex min-w-0 shrink cursor-default items-center gap-2 border-r px-3 text-sm whitespace-nowrap select-none',
    'data-[tab-selected]:bg-background data-[tab-selected]:text-foreground data-[tab-dragging]:opacity-50',
    'focus-visible:ring-ring outline-none focus-visible:ring-1 focus-visible:ring-inset',
  ),
  toolbar: 'flex shrink-0 items-center gap-0.5 px-1',
  tabPanels: 'relative min-h-0 min-w-0 flex-1',
  tabContent: 'h-full min-h-0 min-w-0 overflow-hidden',
  dropIndicator:
    'bg-primary/15 border-primary/60 pointer-events-none z-20 rounded-sm border transition-[inset] duration-150',
  dragPreview:
    'bg-popover text-popover-foreground z-50 rounded-md border px-2 py-1 text-xs shadow-md',
};

export const Dock = <T,>({
  storageKey,
  defaultModel,
  handle,
  label,
  empty,
  keepMounted,
  onChanged,
  single = false,
  children,
}: {
  /** Where the arrangement is saved in this browser. */
  storageKey: string;
  defaultModel: WorkspaceModelInput<T>;
  handle: RefObject<DockHandle<T> | null>;
  /** What a tab shows in the tab strip: an icon and a name. */
  label: (tab: TabNode<T>) => ReactNode;
  /** What a tabset with no tabs shows. */
  empty: ReactNode;
  /**
   * Tabs whose content keeps running while another tab covers it. The rest keep their state
   * but stop their effects until they are shown again.
   */
  keepMounted: (tab: TabNode<T>) => boolean;
  /** The arrangement changed: a tab was added, moved, selected or closed. */
  onChanged: () => void;
  /**
   * There is one set of tabs and no room for more: its strip scrolls sideways instead of
   * squeezing the names, and the buttons that collapse or maximise a set are left out.
   */
  single?: boolean;
  /** The content of one tab. Memoize it: a new function renders every tab again. */
  children: (tab: TabNode<T>) => ReactNode;
}) => {
  const initial = useMemo(() => load<T>(storageKey) ?? defaultModel, [storageKey]);
  const names = useMemo(
    () =>
      single
        ? {
            ...classNames,
            // A finger scrolls the strip; the scrollbar itself is not drawn.
            tabList:
              'flex min-w-0 flex-1 items-stretch overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
            tab: cn(classNames.tab, 'max-w-[62vw] shrink-0'),
            toolbar: 'hidden',
          }
        : classNames,
    [single],
  );
  return (
    <Workspace<T>
      className="h-full w-full"
      workspaceRef={handle}
      defaultModel={initial}
      classNames={names}
      tabsetMinWidth="200px"
      tabsetMinHeight="120px"
      tabRemovalSelectionBehavior="recent"
      lazyTabContent
      hiddenTabBehavior={(tab) => (keepMounted(tab) ? 'keep-mounted' : 'activity')}
      renderEmptyTabset={() => empty}
      onModelChanged={(model) => {
        onChanged();
        // A tab picked from a side panel may be off the end of a strip that scrolls.
        if (single) {
          requestAnimationFrame(() =>
            document
              .querySelector('[data-tab-selected]')
              ?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
          );
        }
        try {
          localStorage.setItem(storageKey, JSON.stringify(model));
        } catch {
          // Storage is full or blocked: the arrangement lasts until the page is closed.
        }
      }}
      renderTabContent={children}
      renderSeparator={(orientation) => (
        <Separator
          className={cn(
            'bg-border focus-visible:bg-ring data-[separator=active]:bg-primary data-[separator=hover]:bg-primary/60 relative shrink-0 outline-none after:absolute after:content-[""]',
            orientation === 'horizontal'
              ? 'w-px after:inset-y-0 after:-left-1 after:w-2'
              : 'h-px after:inset-x-0 after:-top-1 after:h-2',
          )}
        />
      )}
      renderTab={(tab, props) => {
        return (
          <div
            {...props}
            title={tab.title ?? tab.id}
            // The middle button closes a tab, as it does in a browser. Pressing it would
            // otherwise start the browser's own scrolling.
            onMouseDown={(event) => {
              if (event.button === 1) event.preventDefault();
            }}
            onAuxClick={(event) => {
              if (event.button !== 1 || tab.disableClose) return;
              event.preventDefault();
              handle.current?.closeTab(tab.id);
            }}
          >
            {label(tab)}
            <TabCloseButton className="hover:bg-accent -mr-1 inline-flex size-4 shrink-0 items-center justify-center rounded-sm pointer-coarse:size-7 pointer-coarse:-mr-2">
              <X className="size-3" />
            </TabCloseButton>
          </div>
        );
      }}
      renderTabsetToolbar={() => (
        <>
          <TabsetCollapseButton
            className={toolButton}
            title={({ isCollapsed }) => (isCollapsed ? 'Expand' : 'Collapse')}
          >
            <ChevronsDownUp />
          </TabsetCollapseButton>
          <TabsetMaximizeButton
            className={toolButton}
            title={({ isMaximized }) => (isMaximized ? 'Restore' : 'Maximize')}
          >
            {({ isMaximized }) => (isMaximized ? <Minimize2 /> : <Maximize2 />)}
          </TabsetMaximizeButton>
        </>
      )}
    />
  );
};
