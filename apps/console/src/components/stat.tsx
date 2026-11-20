import type { ReactNode } from 'react';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

/** One number with its label, an optional small chart, and a line of context. */
export const Stat = ({
  label,
  value,
  unit,
  hint,
  action,
  spark,
  children,
  loading,
}: {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  hint?: ReactNode;
  action?: ReactNode;
  /** A small trend beside the number. */
  spark?: ReactNode;
  /** A larger chart under the number. */
  children?: ReactNode;
  loading?: boolean;
}) => (
  <Card>
    <CardHeader>
      <CardDescription>{label}</CardDescription>
      <CardTitle className="flex items-baseline gap-1 text-2xl whitespace-nowrap tabular-nums">
        {loading ? <Skeleton className="h-7 w-20" /> : value}
        {unit && !loading && (
          <span className="text-muted-foreground text-sm font-normal">{unit}</span>
        )}
      </CardTitle>
      {(action || spark) && (
        <CardAction className={spark ? 'w-24 self-center' : undefined}>
          {action ?? spark}
        </CardAction>
      )}
    </CardHeader>
    {children && <CardContent>{children}</CardContent>}
    {hint && <CardFooter className="text-muted-foreground mt-auto text-xs">{hint}</CardFooter>}
  </Card>
);

/** A card with a title row and free content: the frame every non-stat panel uses. */
export const Panel = ({
  title,
  description,
  action,
  children,
  flush,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  /** Content runs edge to edge (tables, lists with their own padding). */
  flush?: boolean;
  className?: string;
}) => (
  <Card className={className}>
    <CardHeader>
      <CardTitle className="text-sm">{title}</CardTitle>
      {description && <CardDescription className="text-xs">{description}</CardDescription>}
      {action && <CardAction>{action}</CardAction>}
    </CardHeader>
    <CardContent className={flush ? 'px-0' : undefined}>{children}</CardContent>
  </Card>
);
