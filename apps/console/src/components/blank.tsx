import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item';

/** The empty state: an icon, what is missing, and what would fill it. */
export const Blank = ({
  icon: Icon,
  title,
  children,
  className,
}: {
  icon: LucideIcon;
  title: ReactNode;
  children?: ReactNode;
  className?: string;
}) => (
  <Empty className={className}>
    <EmptyHeader>
      <EmptyMedia variant="icon">
        <Icon />
      </EmptyMedia>
      <EmptyTitle>{title}</EmptyTitle>
      {children && <EmptyDescription>{children}</EmptyDescription>}
    </EmptyHeader>
  </Empty>
);

/**
 * The empty state of a list of items: one row in the list's own shape, so the list is the same
 * height with nothing in it as with one thing in it.
 */
export const BlankItem = ({
  icon: Icon,
  title,
  size,
  children,
  action,
}: {
  icon: LucideIcon;
  title: ReactNode;
  size?: 'default' | 'sm';
  children?: ReactNode;
  action?: ReactNode;
}) => (
  <Item variant="outline" size={size} className="border-dashed">
    <ItemMedia variant="icon">
      <Icon className="text-muted-foreground" />
    </ItemMedia>
    <ItemContent>
      <ItemTitle className="text-muted-foreground">{title}</ItemTitle>
      {children && <ItemDescription>{children}</ItemDescription>}
    </ItemContent>
    {action && <ItemActions>{action}</ItemActions>}
  </Item>
);
