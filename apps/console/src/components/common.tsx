import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';

export const PageHeader = ({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children?: ReactNode;
}) => (
  <header className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1 border-b px-6 py-3">
    <div className="min-w-0">
      <h1 className="text-[15px] font-semibold tracking-tight">{title}</h1>
      {description && <p className="text-muted-foreground truncate text-xs">{description}</p>}
    </div>
    <div className="ml-auto flex items-center gap-2">{children}</div>
  </header>
);

/** A headline number with its label, an optional second line, and an optional chart. */
export const Stat = ({
  label,
  value,
  unit,
  detail,
  icon: Icon,
  children,
  className,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  detail?: ReactNode;
  icon?: LucideIcon;
  children?: ReactNode;
  className?: string;
}) => (
  <Card className={cn('gap-1 p-4', className)}>
    <div className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
      {Icon && <Icon className="size-3.5" />}
      {label}
    </div>
    <div className="flex items-baseline gap-1">
      <span className="tnum text-2xl font-semibold tracking-tight">{value}</span>
      {unit && <span className="text-muted-foreground text-xs">{unit}</span>}
    </div>
    <div className="text-muted-foreground tnum min-h-4 text-[11px]">{detail}</div>
    {children && <div className="mt-1">{children}</div>}
  </Card>
);

export const Empty = ({
  icon: Icon,
  title,
  children,
  className,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
  className?: string;
}) => (
  <div
    className={cn(
      'flex flex-col items-center justify-center gap-2 px-6 py-10 text-center',
      className,
    )}
  >
    <div className="bg-muted text-muted-foreground flex size-9 items-center justify-center rounded-full">
      <Icon className="size-4" />
    </div>
    <div className="text-sm font-medium">{title}</div>
    {children && (
      <div className="text-muted-foreground max-w-sm text-xs leading-relaxed">{children}</div>
    )}
  </div>
);

/** A status dot; `pulse` for things happening right now. */
export const Dot = ({
  tone = 'muted',
  pulse,
}: {
  tone?: 'live' | 'warn' | 'stop' | 'info' | 'muted';
  pulse?: boolean;
}) => {
  const color = {
    live: 'bg-live',
    warn: 'bg-warn',
    stop: 'bg-stop',
    info: 'bg-info',
    muted: 'bg-muted-foreground/50',
  }[tone];
  return (
    <span className="relative inline-flex size-2 shrink-0">
      {pulse && (
        <span
          className={cn(
            'absolute inline-flex size-full animate-ping rounded-full opacity-60',
            color,
          )}
        />
      )}
      <span className={cn('relative inline-flex size-2 rounded-full', color)} />
    </span>
  );
};

const hues = [152, 245, 80, 300, 22, 190, 330, 110];
/** Initials on a colour picked from the name, so the same person always looks the same. */
export const Avatar = ({
  name,
  agent,
  className,
}: {
  name: string;
  agent?: boolean;
  className?: string;
}) => {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  const hue = hues[Math.abs(hash) % hues.length]!;
  return (
    <span
      className={cn(
        'inline-flex size-6 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold uppercase',
        agent && 'bg-primary text-primary-foreground',
        className,
      )}
      style={
        agent
          ? undefined
          : {
              background: `oklch(0.6 0.12 ${hue} / 0.22)`,
              color: `oklch(from var(--foreground) l 0.1 ${hue})`,
            }
      }
      title={name}
    >
      {name.slice(0, 2)}
    </span>
  );
};

export const KeyValue = ({ rows }: { rows: ReadonlyArray<readonly [string, ReactNode]> }) => (
  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
    {rows.map(([key, value]) => (
      <div key={key} className="contents">
        <dt className="text-muted-foreground">{key}</dt>
        <dd className="tnum min-w-0 truncate text-right font-mono">{value}</dd>
      </div>
    ))}
  </dl>
);
