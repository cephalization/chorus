import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export const Card = ({ className, ...props }: ComponentProps<'div'>) => (
  <div
    className={cn('bg-card text-card-foreground flex flex-col rounded-xl border', className)}
    {...props}
  />
);

export const CardHeader = ({ className, ...props }: ComponentProps<'div'>) => (
  <div className={cn('flex items-center gap-2 px-4 pt-3.5 pb-2', className)} {...props} />
);

export const CardTitle = ({ className, ...props }: ComponentProps<'h3'>) => (
  <h3
    className={cn(
      'text-muted-foreground flex items-center gap-1.5 text-xs font-medium [&>svg]:size-3.5',
      className,
    )}
    {...props}
  />
);

export const CardContent = ({ className, ...props }: ComponentProps<'div'>) => (
  <div className={cn('px-4 pb-4', className)} {...props} />
);
