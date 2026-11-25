import { FitAddon, Terminal, init } from 'ghostty-web';
import { RotateCw, SquareTerminal, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Blank } from '@/components/blank';
import { Frame } from '@/components/layout';
import { ToneBadge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { at } from '@/lib/base';
import { useDark } from '@/lib/theme';
import { useWorkspace } from '@/workspace/store';
import { tabId } from '@/workspace/tabs';

/** The terminal engine (Ghostty's, compiled to WebAssembly) is loaded once, on first use. */
let engine: Promise<void> | undefined;

/** A colour of the console's theme as the terminal's renderer wants it: `#rrggbb`. */
const themeColor = (name: string) => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const paint = canvas.getContext('2d', { willReadFrequently: true });
  if (!paint) return '#000000';
  paint.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  paint.fillRect(0, 0, 1, 1);
  const [r, g, b] = paint.getImageData(0, 0, 1, 1).data;
  return `#${[r, g, b].map((v) => (v ?? 0).toString(16).padStart(2, '0')).join('')}`;
};

/** Two `#rrggbb` colours mixed: `share` of the first, the rest of the second. */
const mix = (a: string, b: string, share: number) => {
  const channel = (hex: string, at: number) => parseInt(hex.slice(at, at + 2), 16);
  return `#${[1, 3, 5]
    .map((at) =>
      Math.round(channel(a, at) * share + channel(b, at) * (1 - share))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
};

/** The sixteen colours programs ask for by number, readable on either background. */
const palette = (dark: boolean) =>
  dark
    ? {
        black: '#1b1f27',
        red: '#f47067',
        green: '#57c98a',
        yellow: '#e0b862',
        blue: '#6cb6ff',
        magenta: '#d39bf5',
        cyan: '#5fcfd6',
        white: '#c9d1d9',
        brightBlack: '#6b7482',
        brightRed: '#ff938a',
        brightGreen: '#7ee0a6',
        brightYellow: '#f0cf85',
        brightBlue: '#96d0ff',
        brightMagenta: '#e2bdfb',
        brightCyan: '#8fe3e8',
        brightWhite: '#f0f3f6',
      }
    : {
        black: '#24292f',
        red: '#c5221f',
        green: '#12784a',
        yellow: '#8a6100',
        blue: '#0b62d6',
        magenta: '#8431c4',
        cyan: '#11767c',
        white: '#6b7482',
        brightBlack: '#57606a',
        brightRed: '#a8201d',
        brightGreen: '#0f6a41',
        brightYellow: '#6f4e00',
        brightBlue: '#0a55ba',
        brightMagenta: '#7029a8',
        brightCyan: '#0e6469',
        brightWhite: '#8c959f',
      };

type State = 'connecting' | 'open' | 'lost' | 'ended' | 'refused';

/**
 * A shell in the workers' sandbox, as a tab: the same machine, user and files the workers
 * use. The shell keeps running while the tab is closed or the page reloaded, and coming back
 * shows its recent output again. It ends when its shell exits or is ended from here.
 */
export const TerminalPane = ({ id, cwd }: { id: string; cwd?: string | undefined }) => {
  const { close } = useWorkspace();
  const dark = useDark();
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<State>('connecting');
  const [code, setCode] = useState<number>();
  /** Raised to connect again after the connection was lost. */
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let gone = false;
    let terminal: Terminal | undefined;
    let socket: WebSocket | undefined;
    let watch: ResizeObserver | undefined;
    setState('connecting');

    void (engine ??= init()).then(() => {
      if (gone) return;
      terminal = new Terminal({
        cursorBlink: true,
        fontSize: 13,
        fontFamily: "'Geist Mono Variable', ui-monospace, 'SF Mono', Menlo, monospace",
        scrollback: 10_000,
        theme: {
          background: themeColor('--background'),
          foreground: themeColor('--foreground'),
          cursor: themeColor('--primary'),
          // Selected text: the accent colour laid over the background, with the text in the
          // ordinary text colour, so that a selection reads clearly in either theme.
          selectionBackground: mix(themeColor('--primary'), themeColor('--background'), 0.38),
          selectionForeground: themeColor('--foreground'),
          ...palette(dark),
        },
      });
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      terminal.open(element);
      fit.fit();

      const query = new URLSearchParams({
        id,
        cols: String(terminal.cols),
        rows: String(terminal.rows),
        ...(cwd ? { cwd } : {}),
      });
      const address = new URL(at(`/api/terminal?${query.toString()}`), location.href);
      address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(address);
      socket.binaryType = 'arraybuffer';
      const text = new TextEncoder();
      let opened = false;
      socket.onopen = () => {
        opened = true;
        setState('open');
        terminal?.focus();
      };
      socket.onmessage = (event) => {
        if (typeof event.data !== 'string') return terminal?.write(new Uint8Array(event.data));
        const message = JSON.parse(event.data) as { type?: string; code?: number };
        if (message.type === 'exit') {
          setCode(message.code);
          setState('ended');
        }
      };
      socket.onclose = () =>
        // A socket that never opened was turned away: terminals are the owner's.
        setState((now) => (now === 'ended' ? now : opened ? 'lost' : 'refused'));
      terminal.onData((data) => {
        if (socket?.readyState === WebSocket.OPEN) socket.send(text.encode(data));
      });
      terminal.onResize(({ cols, rows }) => {
        if (socket?.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'resize', cols, rows }));
        }
      });
      // The tab is resized with its tabset and with the window.
      watch = new ResizeObserver(() => {
        if (element.clientWidth > 0 && element.clientHeight > 0) fit.fit();
      });
      watch.observe(element);
    });

    return () => {
      gone = true;
      watch?.disconnect();
      socket?.close();
      terminal?.dispose();
      element.replaceChildren();
    };
    // A new theme draws a new terminal; the shell and its recent output are the same.
  }, [id, cwd, dark, attempt]);

  const end = async () => {
    await fetch(at('/api/terminals/kill'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id }),
    }).catch(() => undefined);
    close(tabId({ kind: 'terminal', id }));
  };

  if (state === 'refused') {
    return (
      <Blank icon={SquareTerminal} title="No terminal here" className="h-full">
        A terminal is a shell in the workers&apos; sandbox. Only the owner of this deployment can
        open one, and the deployment needs a sandbox.
      </Blank>
    );
  }
  return (
    <Frame>
      {/* A thin bar, not a header: a terminal is usually a short panel along the bottom. */}
      <div className="text-muted-foreground flex h-8 shrink-0 items-center gap-2 border-b px-3 text-xs">
        <span className="min-w-0 flex-1 truncate">
          Sandbox shell{cwd ? <span className="font-mono"> · {cwd}</span> : null}
        </span>
        {state === 'connecting' && <ToneBadge tone="muted">connecting</ToneBadge>}
        {state === 'lost' && (
          <>
            <ToneBadge tone="warn">disconnected</ToneBadge>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => setAttempt((n) => n + 1)}
            >
              <RotateCw />
              Reconnect
            </Button>
          </>
        )}
        {state === 'ended' && (
          <ToneBadge tone="muted">shell ended{code ? ` (${code})` : ''}</ToneBadge>
        )}
        <Button
          variant="ghost"
          size="icon"
          className="size-6"
          title="End this shell and close the tab"
          onClick={() => void end()}
        >
          <Trash2 />
          <span className="sr-only">End terminal</span>
        </Button>
      </div>
      {/* The terminal draws on a canvas it sizes itself; the padding belongs to this frame. */}
      <div className="bg-background min-h-0 flex-1 overflow-hidden p-2">
        {/* The terminal makes this element editable so that keyboards reach it, and the browser
            would then draw its own text cursor at the element's start, beside the terminal's.
            That one is hidden; the terminal draws the real cursor on its canvas. */}
        <div ref={host} className="h-full w-full caret-transparent outline-none" />
      </div>
    </Frame>
  );
};
