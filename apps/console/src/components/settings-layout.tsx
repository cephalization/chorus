import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * The layout of a page of settings: groups one under another with a line between them, and no
 * cards. In a wide tab a group has its name and what it is for on the left and its controls on
 * the right; in a narrow one the controls go underneath. The widths are those of the tab, not
 * of the window.
 */
export const Sections = ({ className, children }: { className?: string; children: ReactNode }) => (
  <div className={cn('@container flex max-w-5xl flex-col', className)}>{children}</div>
);

export const Section = ({
  title,
  description,
  children,
}: {
  title: ReactNode;
  /** What the group is for, in a sentence or two. */
  description?: ReactNode;
  children: ReactNode;
}) => (
  <section className="grid gap-x-10 gap-y-4 border-t py-6 first:border-t-0 first:pt-0 last:pb-0 @3xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
    <div className="flex flex-col gap-1">
      <h3 className="text-sm font-medium">{title}</h3>
      {description && (
        <div className="text-muted-foreground text-sm text-pretty">{description}</div>
      )}
    </div>
    <div className="min-w-0">{children}</div>
  </section>
);

/** Rows of a list inside a group: a line between them, and nothing around them. */
export const Rows = ({ children }: { children: ReactNode }) => (
  <ul role="list" className="divide-y">
    {children}
  </ul>
);

export const Row = ({
  title,
  description,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  /** The row's controls, on the right. */
  children?: ReactNode;
}) => (
  <li className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <div className="flex min-w-0 items-center gap-2 text-sm font-medium">{title}</div>
      {description && <div className="text-muted-foreground truncate text-sm">{description}</div>}
    </div>
    {children && <div className="flex shrink-0 items-center gap-1">{children}</div>}
  </li>
);
