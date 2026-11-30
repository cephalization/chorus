import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AudioLines,
  ChevronRight,
  FileAudio,
  FileText,
  FileVideo,
  Images,
  Keyboard,
  Maximize2,
  PanelRightOpen,
  X,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DecisionBadge, ToneBadge } from '@/components/status';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { isPage } from '@/components/page-frame';
import { VerdictBars } from '@/components/verdict';
import { Checkbox } from '@/components/ui/checkbox';
import { MovedMarker, MovePrompt, SessionCard, WorkRow } from '@/components/work';
import { clock, initials, ms } from '@/lib/format';
import { isImage, mediaKind, rawUrl } from '@/lib/files';
import { cn } from '@/lib/utils';
import { useWorkspace } from '@/workspace/store';
import { tabId } from '@/workspace/tabs';
import type { Classification, Line } from '@/zero/schema';

export type TranscriptLine = Line & { readonly classifications: ReadonlyArray<Classification> };

const HUES = ['bg-chart-2/20', 'bg-chart-3/20', 'bg-chart-4/20', 'bg-chart-5/20'];
const hue = (id: string) => {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return HUES[h % HUES.length]!;
};

/**
 * One picture, large, over the page. The buttons in its corner fill the screen with it and
 * open it as a file in a tab.
 */
const ImagePreview = ({
  path,
  onClose,
  onOpenFile,
}: {
  path: string | undefined;
  onClose: () => void;
  onOpenFile: (path: string) => void;
}) => {
  const frame = useRef<HTMLDivElement>(null);
  // Kept while the dialog closes, so the picture does not vanish before it has faded out.
  const shown = useRef(path);
  if (path) shown.current = path;
  const current = shown.current;
  const fullscreen = () => {
    const el = frame.current;
    // Phones have no fullscreen for a picture: there it opens by itself in a new tab.
    if (el?.requestFullscreen) void el.requestFullscreen().catch(() => undefined);
    else if (current) window.open(rawUrl(current), '_blank', 'noopener');
  };
  return (
    <Dialog open={path !== undefined} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 p-0 sm:max-w-5xl"
      >
        <DialogHeader className="flex-row items-center gap-2 border-b py-2 pr-2 pl-4">
          <DialogTitle className="min-w-0 flex-1 truncate font-mono text-sm font-normal">
            {current ? `/${current}` : ''}
          </DialogTitle>
          <DialogDescription className="sr-only">
            A picture shown in the conversation.
          </DialogDescription>
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            title="Open the file in a tab"
            onClick={() => current && onOpenFile(current)}
          >
            <FileText />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            title="Fullscreen"
            onClick={fullscreen}
          >
            <Maximize2 />
          </Button>
          <DialogClose asChild>
            <Button variant="ghost" size="icon" className="size-8" title="Close">
              <X />
            </Button>
          </DialogClose>
        </DialogHeader>
        <div
          ref={frame}
          className="bg-muted/30 flex min-h-0 flex-1 items-center justify-center overflow-auto p-4 fullscreen:bg-black fullscreen:p-0"
        >
          {current && (
            <img
              src={rawUrl(current)}
              alt={current}
              className="max-h-full max-w-full object-contain"
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};

/** What kind of file a path names, in a word, for its card. */
const fileKind = (path: string) => {
  const media = mediaKind(path);
  if (media === 'audio') return 'Audio';
  if (media === 'video') return 'Video';
  if (isPage(path)) return 'Page';
  if (/\.(md|markdown)$/i.test(path)) return path.startsWith('notes/') ? 'Note' : 'Document';
  if (/\.(log|txt)$/i.test(path)) return 'Text';
  if (/\.(diff|patch)$/i.test(path)) return 'Diff';
  if (/\.(json|ya?ml|toml|csv)$/i.test(path)) return 'Data';
  return 'File';
};

/**
 * A file an agent referred to, as a card: what it is, its name, and where it lives. Sound and
 * video play in the card. Clicking it opens the file beside the conversation.
 */
const FileCard = ({ path, onOpen }: { path: string; onOpen: () => void }) => {
  const media = mediaKind(path);
  const at = path.lastIndexOf('/');
  const name = path.slice(at + 1);
  const folder = `/${path.slice(0, Math.max(at, 0))}`;
  const Icon = media === 'audio' ? FileAudio : media === 'video' ? FileVideo : FileText;
  return (
    <div className="bg-muted/40 overflow-hidden rounded-md border">
      <button
        type="button"
        title={`Open /${path} beside this conversation`}
        onClick={onOpen}
        className="hover:bg-accent/60 focus-visible:ring-ring/50 flex w-full items-center gap-3 px-3 py-2 text-left outline-none focus-visible:ring-[3px]"
      >
        <span className="bg-background text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-md border">
          <Icon className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{name}</span>
          <span className="text-muted-foreground block truncate text-xs">
            {fileKind(path)} · <span className="font-mono">{folder}</span>
          </span>
        </span>
        <PanelRightOpen className="text-muted-foreground size-4 shrink-0" />
      </button>
      {media === 'audio' && (
        <audio src={rawUrl(path)} controls preload="none" className="w-full border-t" />
      )}
      {media === 'video' && (
        <video src={rawUrl(path)} controls preload="metadata" className="w-full border-t" />
      )}
    </div>
  );
};

/** Files an agent showed: pictures drawn in place, anything else as a link. Each opens its file. */
const Shown = ({ line, agent }: { line: TranscriptLine; agent: string }) => {
  const { open } = useWorkspace();
  const shown = useMemo(() => {
    try {
      const parsed = JSON.parse(line.text) as { paths?: unknown; caption?: unknown };
      return {
        paths: Array.isArray(parsed.paths) ? parsed.paths.filter((p) => typeof p === 'string') : [],
        caption: typeof parsed.caption === 'string' ? parsed.caption : undefined,
      };
    } catch {
      return { paths: [] as string[], caption: undefined };
    }
  }, [line.text]);
  const name = (path: string) => path.split('/').pop() ?? path;
  /** A file opens in a tab next to this conversation's, so both stay in view. */
  const openBeside = (path: string) =>
    open({ kind: 'file', path }, { beside: tabId({ kind: 'session', id: line.sessionId }) });
  /** The picture being looked at in the preview, if any. */
  const [looking, setLooking] = useState<string>();
  return (
    <div className="flex gap-3 px-4 py-2">
      <ImagePreview
        path={looking}
        onClose={() => setLooking(undefined)}
        onOpenFile={(path) => {
          setLooking(undefined);
          openBeside(path);
        }}
      />
      <Avatar className="size-7">
        <AvatarFallback className="bg-primary/15 text-primary text-xs">
          <Images className="size-3.5" />
        </AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {/* Images a person sent with a line carry that person's name; the rest are the agent's. */}
          <span className={cn('text-sm font-medium', !line.speaker && 'text-primary')}>
            {line.speaker ?? agent}
          </span>
          <span className="text-muted-foreground font-mono text-xs tabular-nums">
            {clock(line.t)}
          </span>
        </div>
        {shown.caption && <p className="text-sm leading-relaxed wrap-anywhere">{shown.caption}</p>}
        <div className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-2">
          {shown.paths.map((path) =>
            isImage(path) ? (
              <button
                key={path}
                type="button"
                title={`Look at ${name(path)}`}
                onClick={() => setLooking(path)}
                className="bg-muted/40 hover:border-ring focus-visible:ring-ring/50 overflow-hidden rounded-md border text-left outline-none focus-visible:ring-[3px]"
              >
                <img
                  src={rawUrl(path)}
                  alt={name(path)}
                  loading="lazy"
                  className="aspect-video w-full object-contain"
                />
                <span className="text-muted-foreground block truncate border-t px-2 py-1 font-mono text-xs">
                  {name(path)}
                </span>
              </button>
            ) : (
              <FileCard key={path} path={path} onOpen={() => openBeside(path)} />
            ),
          )}
        </div>
      </div>
    </div>
  );
};

/** Choosing lines to move to another session. */
export type Selecting = {
  readonly selected: ReadonlySet<string>;
  readonly toggle: (line: TranscriptLine) => void;
  /** Whether this person may move the line: the owner any, others only their own. */
  readonly allowed: (line: TranscriptLine) => boolean;
};

const MOVABLE = new Set(['utterance', 'said', 'files']);

const Row = ({
  line,
  agent,
  selecting,
}: {
  line: TranscriptLine;
  agent: string;
  selecting?: Selecting | undefined;
}) => {
  if (!selecting || !MOVABLE.has(line.kind)) return <Line line={line} agent={agent} />;
  const allowed = selecting.allowed(line);
  return (
    <label className={cn('flex items-start', allowed && 'cursor-pointer')}>
      <Checkbox
        className="mt-3.5 ml-3"
        checked={selecting.selected.has(line.id)}
        disabled={!allowed}
        onCheckedChange={() => selecting.toggle(line)}
        aria-label="Select this line"
      />
      <div className="min-w-0 flex-1">
        <Line line={line} agent={agent} />
      </div>
    </label>
  );
};

const Line = ({ line, agent }: { line: TranscriptLine; agent: string }) => {
  if (line.kind === 'files') return <Shown line={line} agent={agent} />;
  if (line.kind === 'work') return <WorkRow line={line} />;
  if (line.kind === 'session') return <SessionCard line={line} />;
  if (line.kind === 'moved') return <MovedMarker line={line} />;
  if (line.kind === 'prompt') return <MovePrompt line={line} />;
  const said = line.kind === 'said';
  const turn = line.classifications.find((g) => g.classifier === 'turn') ?? line.classifications[0];
  return (
    <div className="flex gap-3 px-4 py-2">
      <Avatar className="size-7">
        <AvatarFallback
          className={cn('text-xs', said ? 'bg-primary/15 text-primary' : hue(line.speakerId ?? ''))}
        >
          {said ? <AudioLines className="size-3.5" /> : initials(line.speaker ?? '?')}
        </AvatarFallback>
      </Avatar>
      <Collapsible className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cn('text-sm font-medium', said && 'text-primary')}>
            {said ? agent : line.speaker}
          </span>
          <span className="text-muted-foreground font-mono text-xs tabular-nums">
            {clock(line.t)}
          </span>
          {line.typed && <Keyboard className="text-muted-foreground size-3.5" aria-label="Typed" />}
          {line.interrupted && <ToneBadge tone="warn">interrupted</ToneBadge>}
          {line.classifications.map((g) => (
            <DecisionBadge
              key={g.id}
              decision={g.classifier === 'overlap' ? `interruption: ${g.decision}` : g.decision}
            />
          ))}
          {turn && (
            <CollapsibleTrigger className="text-muted-foreground hover:text-foreground group inline-flex items-center text-xs">
              <ChevronRight className="size-3 transition-transform group-data-[state=open]:rotate-90" />
              scores
            </CollapsibleTrigger>
          )}
        </div>
        <p className="text-sm leading-relaxed wrap-anywhere">{line.text}</p>
        {turn && (
          <CollapsibleContent className="bg-muted/50 mt-2 max-w-md rounded-md border p-3">
            <div className="text-muted-foreground mb-2 text-xs">
              {turn.classifier === 'turn' ? 'Reply' : 'Interruption'} classifier: {turn.decision},{' '}
              {ms(turn.ms)}.
            </div>
            <VerdictBars verdict={turn.verdict} />
          </CollapsibleContent>
        )}
      </Collapsible>
    </div>
  );
};

/**
 * A conversation, oldest line first. Only the rows on screen exist in the page, so a
 * two-thousand-line call scrolls like a twenty-line one. The view follows new lines while it
 * is at the bottom, and stays put when you have scrolled up to read.
 */
export const Transcript = ({
  lines,
  agent,
  speaking,
  selecting,
}: {
  lines: ReadonlyArray<TranscriptLine>;
  agent: string;
  speaking?: string | null | undefined;
  selecting?: Selecting | undefined;
}) => {
  const scroller = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const virtual = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 64,
    getItemKey: (index) => lines[index]!.id,
    overscan: 12,
  });
  const last = lines.at(-1)?.id;
  useLayoutEffect(() => {
    if (following && lines.length) virtual.scrollToIndex(lines.length - 1, { align: 'end' });
  }, [last, following, lines.length]);
  // Row heights are measured after the first paint; land on the true bottom once they are.
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      if (following && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    });
    return () => cancelAnimationFrame(id);
  }, [last, speaking]);

  return (
    <div
      ref={scroller}
      className="min-h-0 flex-1 overflow-y-auto"
      onScroll={(e) => {
        const el = e.currentTarget;
        setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
      }}
    >
      <div className="relative w-full" style={{ height: virtual.getTotalSize() }}>
        {virtual.getVirtualItems().map((item) => (
          <div
            key={item.key}
            ref={virtual.measureElement}
            data-index={item.index}
            className="absolute top-0 left-0 w-full"
            style={{ transform: `translateY(${item.start}px)` }}
          >
            <Row line={lines[item.index]!} agent={agent} selecting={selecting} />
          </div>
        ))}
      </div>
      {speaking && (
        <div className="flex gap-3 px-4 py-2">
          <Avatar className="size-7">
            <AvatarFallback className="bg-primary/15 text-primary">
              <AudioLines className="size-3.5 animate-pulse" />
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-primary text-sm font-medium">{agent}</span>
              <ToneBadge tone="live">playing</ToneBadge>
            </div>
            <p className="text-muted-foreground text-sm leading-relaxed wrap-anywhere">
              {speaking}
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
