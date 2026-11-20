import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * Page layout, in one place. Every page is either a scrolling column of sections (`Page`) or
 * a fixed frame of panes that scroll on their own (`Frame`). Spacing between things is always
 * `gap-4`; nothing else on a page sets margins.
 */
export const Page = ({ className, ...props }: ComponentProps<'div'>) => (
  <div className="h-full overflow-y-auto">
    <div className={cn('mx-auto flex max-w-screen-2xl flex-col gap-4 p-4', className)} {...props} />
  </div>
);

export const Frame = ({ className, ...props }: ComponentProps<'div'>) => (
  <div className={cn('flex h-full min-h-0 flex-col overflow-hidden', className)} {...props} />
);

/** A row of equal cards that wraps: 1, 2 or 4 across. */
export const StatGrid = ({ className, ...props }: ComponentProps<'div'>) => (
  <div className={cn('grid gap-4 sm:grid-cols-2 xl:grid-cols-4', className)} {...props} />
);

/** Main content beside a narrower column, stacking on small screens. */
export const Columns = ({ className, ...props }: ComponentProps<'div'>) => (
  <div
    className={cn('grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]', className)}
    {...props}
  />
);

export const Stack = ({ className, ...props }: ComponentProps<'div'>) => (
  <div className={cn('flex min-w-0 flex-col gap-4', className)} {...props} />
);

/** The strip at the top of a pane: a title on the left, controls on the right. */
export const PaneHeader = ({
  title,
  description,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  className?: string;
}) => (
  <div className={cn('flex min-h-12 shrink-0 items-center gap-3 border-b px-4 py-2', className)}>
    <div className="min-w-0 flex-1">
      <div className="truncate text-sm font-medium">{title}</div>
      {description && <div className="text-muted-foreground truncate text-xs">{description}</div>}
    </div>
    {children}
  </div>
);

/** Label and value pairs, aligned the same way wherever facts are listed. */
export const Facts = ({
  rows,
  className,
}: {
  rows: ReadonlyArray<readonly [label: ReactNode, value: ReactNode]>;
  className?: string;
}) => (
  <dl className={cn('grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm', className)}>
    {rows.map(([label, value], i) => (
      <div key={i} className="col-span-2 grid grid-cols-subgrid items-baseline">
        <dt className="text-muted-foreground">{label}</dt>
        <dd className="truncate text-right font-mono text-xs tabular-nums">{value}</dd>
      </div>
    ))}
  </dl>
);
