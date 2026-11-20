/**
 * An arrangement of tabbed panes that a person can drag, split, resize, collapse and maximize,
 * built on the Workspace of react-resizable-panels. The arrangement is saved in this browser
 * and restored on the next visit.
 */
import { ChevronsDownUp, Maximize2, Minimize2, X, type LucideIcon } from 'lucide-react';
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
  const out: { tab: TabNode<T>; tabsetId: string }[] = [];
  const walk = (node: WorkspaceNode<T>) => {
    if (node.type === 'tabset') for (const tab of node.tabs) out.push({ tab, tabsetId: node.id });
    else node.children.forEach(walk);
  };
  walk(model.root);
  for (const floating of model.floating ?? []) {
    for (const tab of floating.tabs) out.push({ tab, tabsetId: floating.id });
  }
  return out;
};

const load = <T,>(key: string, required: ReadonlyArray<string>): WorkspaceModel<T> | undefined => {
  try {
    const saved = normalizeWorkspaceModel<T>(JSON.parse(localStorage.getItem(key) ?? 'null'));
    if (!saved) return undefined;
    const ids = new Set(tabsOf(saved).map(({ tab }) => tab.id));
    // A saved arrangement from an older build may lack a pane this one needs.
    return required.every((id) => ids.has(id)) ? saved : undefined;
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
  required,
  handle,
  icon,
  children,
}: {
  /** Where the arrangement is saved in this browser. */
  storageKey: string;
  defaultModel: WorkspaceModelInput<T>;
  /** Tab ids the page cannot do without; a saved arrangement missing one is discarded. */
  required: ReadonlyArray<string>;
  handle: RefObject<DockHandle<T> | null>;
  icon: (tab: TabNode<T>) => LucideIcon;
  /** The content of one tab. Memoize it: a new function renders every tab again. */
  children: (tab: TabNode<T>) => ReactNode;
}) => {
  const initial = useMemo(() => load<T>(storageKey, required) ?? defaultModel, [storageKey]);
  return (
    <Workspace<T>
      className="h-full w-full"
      workspaceRef={handle}
      defaultModel={initial}
      classNames={classNames}
      tabsetMinWidth="200px"
      tabsetMinHeight="120px"
      tabRemovalSelectionBehavior="recent"
      lazyTabContent
      onModelChanged={(model) => {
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
        const Icon = icon(tab);
        return (
          <div {...props} title={tab.title ?? tab.id}>
            <Icon className="size-3.5 shrink-0" />
            <span className="truncate">{tab.title ?? tab.id}</span>
            <TabCloseButton className="hover:bg-accent -mr-1 inline-flex size-4 shrink-0 items-center justify-center rounded-sm">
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
