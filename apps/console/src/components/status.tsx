import type { ComponentProps } from 'react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export type Tone = 'live' | 'warn' | 'stop' | 'info' | 'muted';

const DOT: Record<Tone, string> = {
  live: 'bg-live',
  warn: 'bg-warn',
  stop: 'bg-stop',
  info: 'bg-info',
  muted: 'bg-muted-foreground/50',
};

const TINT: Record<Tone, string> = {
  live: 'border-live/30 bg-live/10 text-live',
  warn: 'border-warn/30 bg-warn/10 text-warn',
  stop: 'border-stop/30 bg-stop/10 text-stop',
  info: 'border-info/30 bg-info/10 text-info',
  muted: 'text-muted-foreground',
};

export const Dot = ({ tone, pulse }: { tone: Tone; pulse?: boolean }) => (
  <span className="relative flex size-2 shrink-0" aria-hidden>
    {pulse && (
      <span
        className={cn(
          'absolute inline-flex size-full animate-ping rounded-full opacity-60',
          DOT[tone],
        )}
      />
    )}
    <span className={cn('relative inline-flex size-2 rounded-full', DOT[tone])} />
  </span>
);

/** A badge in one of the console's four meanings. */
export const ToneBadge = ({
  tone,
  className,
  ...props
}: ComponentProps<typeof Badge> & { tone: Tone }) => (
  <Badge variant="outline" className={cn(TINT[tone], className)} {...props} />
);

export const decisionTone = (decision: string): Tone =>
  decision === 'reply' || decision === 'stop' ? 'live' : decision === 'maybe' ? 'warn' : 'muted';

export const DecisionBadge = ({ decision }: { decision: string }) => (
  <ToneBadge tone={decisionTone(decision)}>{decision}</ToneBadge>
);

export const outcomeTone = (outcome: string | null | undefined): Tone =>
  outcome === 'done'
    ? 'muted'
    : outcome === 'failed'
      ? 'stop'
      : outcome === 'interrupted'
        ? 'warn'
        : 'info';
