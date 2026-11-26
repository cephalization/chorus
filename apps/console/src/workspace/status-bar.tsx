/** One line along the bottom: whether the data is current, and what is running now. */
import { STATUS, atWork } from '@/lib/agents';
import { useConnectionState, useQuery } from '@rocicorp/zero/react';
import { Mic, MicOff, PhoneOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { Dot, type Tone } from '@/components/status';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Elapsed, useNow } from '@/lib/time';
import { leaveCall, setMuted, useCall } from '@/lib/voice';
import { sessionTitle } from '@/panes/session';
import { useRuntime } from '@/zero/hooks';
import { queries } from '@/zero/queries';
import { useWorkspace } from './store.ts';

const cell = 'flex min-w-0 shrink-0 items-center gap-1.5 px-2';
const button = `${cell} hover:bg-accent hover:text-foreground h-full outline-none focus-visible:bg-accent`;

/** Two things can be down: the sync connection to this browser, and the runtime itself. */
const Health = () => {
  const connection = useConnectionState();
  const runtime = useRuntime();
  const now = useNow(5000);
  const synced = connection.name === 'connected';
  const stale = runtime ? now - runtime.heartbeatAt > 15_000 : false;
  const [tone, label, detail]: [Tone, string, string] = !synced
    ? connection.name === 'connecting' || connection.name === 'initializing'
      ? ['warn', 'Connecting', 'Opening the sync connection. Cached data is shown meanwhile.']
      : [
          'stop',
          'Offline',
          `The sync connection is ${connection.name}. Showing the last data received.`,
        ]
    : !runtime
      ? ['warn', 'No runtime yet', 'Connected. The database has no runtime row yet.']
      : stale
        ? [
            'stop',
            'Runtime down',
            'No heartbeat from the runtime for 15 seconds. Showing the last recorded data.',
          ]
        : ['live', 'Live', 'Connected. The runtime heartbeat is current.'];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cell}>
          <Dot tone={tone} pulse={tone !== 'live'} />
          <span className="text-foreground">{label}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{detail}</TooltipContent>
    </Tooltip>
  );
};

/** The voice call this browser is in, wherever in the workspace you are looking. */
const Call = () => {
  const call = useCall();
  const { open } = useWorkspace();
  const [session] = useQuery(queries.sessions.byId({ id: call.sessionId ?? '' }));
  if (!call.sessionId || call.status === 'idle') return null;
  const id = call.sessionId;
  return (
    <>
      <button type="button" className={button} onClick={() => open({ kind: 'session', id })}>
        <Dot tone={call.status === 'joined' ? 'live' : 'warn'} pulse={call.selfSpeaking} />
        <span className="text-foreground max-w-40 truncate">
          {call.status === 'joined' ? 'Your voice is in' : 'Moving your voice to'}
          {session ? ` ${sessionTitle(session)}` : ' a session'}
        </span>
      </button>
      <button
        type="button"
        className={`${button} [&_svg]:size-3.5`}
        aria-label={call.muted ? 'Unmute your microphone' : 'Mute your microphone'}
        onClick={() => setMuted(!call.muted)}
      >
        {call.muted ? <MicOff className="text-stop" /> : <Mic />}
      </button>
      <button
        type="button"
        className={`${button} [&_svg]:size-3.5`}
        aria-label="Leave voice"
        onClick={leaveCall}
      >
        <PhoneOff />
      </button>
    </>
  );
};

export const StatusBar = () => {
  const { open, show } = useWorkspace();
  const runtime = useRuntime();
  const [live] = useQuery(queries.sessions.live());
  const [agents] = useQuery(queries.agents());
  const facts: ReactNode[] = runtime
    ? [runtime.agent, runtime.release, runtime.model ?? 'no model'].map((text, i) => (
        <span key={i} className={`${cell} hidden truncate md:flex`}>
          {text}
        </span>
      ))
    : [];
  return (
    // On a very short window (a phone on its side) this line is left out: what is being read
    // needs the height more.
    <footer className="bg-muted/40 text-muted-foreground flex h-6 shrink-0 items-stretch overflow-hidden border-t text-xs whitespace-nowrap [@media(max-height:420px)]:hidden">
      <Health />
      <Call />
      {facts}
      <button type="button" className={button} onClick={() => show('sessions')}>
        <Dot tone={live.length ? 'live' : 'muted'} pulse={live.length > 0} />
        {live.length} live
      </button>
      {agents
        .filter((agent) => agent.status !== 'stopped')
        .map((agent) => (
          <button
            key={agent.name}
            type="button"
            className={button}
            onClick={() => open({ kind: 'agent', name: agent.name })}
          >
            <Dot tone={atWork(agent.status) ? 'info' : 'muted'} pulse={atWork(agent.status)} />
            {agent.name} {STATUS[agent.status]}
          </button>
        ))}
      <div className="flex-1" />
      {runtime && (
        <span className={`${cell} hidden sm:flex`}>
          up <Elapsed since={runtime.startedAt} />
        </span>
      )}
    </footer>
  );
};
