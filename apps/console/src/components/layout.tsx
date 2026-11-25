import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * Tab layout, in one place. A tab's content is either a scrolling column of sections (`Page`)
 * or a fixed frame of parts that scroll on their own (`Frame`). Spacing between things is
 * always `gap-4`; nothing else sets margins.
 *
 * A tab can be any width, so the grids here break on the width of the tab (container
 * queries), not the width of the window.
 */
export const Page = ({ className, ...props }: ComponentProps<'div'>) => (
  <div className="@container h-full overflow-y-auto">
    <div className={cn('mx-auto flex max-w-screen-2xl flex-col gap-4 p-4', className)} {...props} />
  </div>
);

export const Frame = ({ className, ...props }: ComponentProps<'div'>) => (
  <div className={cn('flex h-full min-h-0 flex-col overflow-hidden', className)} {...props} />
);

/** A row of equal cards that wraps: 1, 2 or 4 across. */
export const StatGrid = ({ className, ...props }: ComponentProps<'div'>) => (
  <div className={cn('grid gap-4 @xl:grid-cols-2 @5xl:grid-cols-4', className)} {...props} />
);

/** Main content beside a narrower column, stacking in a narrow tab. */
export const Columns = ({ className, ...props }: ComponentProps<'div'>) => (
  <div
    className={cn('grid items-start gap-4 @5xl:grid-cols-[minmax(0,1fr)_22rem]', className)}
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
  // Tighter on a phone-width or short window: the header is not what people came to read.
  <div
    className={cn(
      'flex min-h-12 shrink-0 items-center gap-3 border-b px-4 py-2 max-[480px]:gap-2 max-[480px]:px-3 [@media(max-height:600px)]:min-h-10 [@media(max-height:600px)]:py-1',
      className,
    )}
  >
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
