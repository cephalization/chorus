import { ArrowRightLeft, Mic, MicOff, Phone, PhoneOff } from 'lucide-react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useUser } from '@/lib/auth';
import { initials } from '@/lib/format';
import { unlockAudio } from '@/lib/room';
import { joinCall, leaveCall, setMuted, useCall, useRoomInfo, voiceSupport } from '@/lib/voice';
import { cn } from '@/lib/utils';

/** The people in a session's voice call. A ring marks whoever is speaking. */
export const Callers = ({ sessionId }: { sessionId: string }) => {
  const user = useUser();
  const call = useCall();
  const { voice } = useRoomInfo(sessionId);
  if (!voice.length) return null;
  const here = call.sessionId === sessionId;
  return (
    <div className="flex items-center -space-x-1.5" aria-label="In the voice call">
      {voice.map((caller) => {
        const speaking =
          here && (caller.id === user.id ? call.selfSpeaking : call.speaking.has(caller.slot));
        return (
          <Tooltip key={caller.id}>
            <TooltipTrigger asChild>
              <Avatar
                className={cn(
                  'ring-background size-7 ring-2 transition-shadow',
                  speaking && 'ring-live',
                  caller.muted && 'opacity-60',
                )}
              >
                <AvatarFallback className="text-xs">{initials(caller.name)}</AvatarFallback>
              </Avatar>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {caller.name}
              {caller.muted ? ' (muted)' : ''}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
};

/**
 * Voice for one session. With no voice anywhere: start or join its call. With voice in another
 * session: "Talk here", which moves it. With voice here: mute, and leave voice altogether.
 */
export const CallControls = ({ sessionId }: { sessionId: string }) => {
  const call = useCall();
  const { voice } = useRoomInfo(sessionId);
  const here = call.sessionId === sessionId;
  const elsewhere = !here && call.status !== 'idle';
  if (!here || call.status === 'idle') {
    const unsupported = voiceSupport();
    const label = elsewhere ? 'Talk here' : voice.length ? 'Join voice' : 'Start voice';
    const button = (
      <Button
        size="sm"
        variant={voice.length || elsewhere ? 'default' : 'outline'}
        disabled={unsupported !== undefined}
        onClick={() => {
          unlockAudio();
          void joinCall(sessionId);
        }}
      >
        {elsewhere ? <ArrowRightLeft /> : <Phone />}
        {/* The name stays for screen readers when a narrow pane shows only the icon. */}
        <span className="sr-only @xl:not-sr-only">{label}</span>
      </Button>
    );
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={unsupported ? 0 : -1}>{button}</span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-64">
          {unsupported ??
            (elsewhere
              ? 'Move your voice to this session. Your microphone stays on.'
              : 'Talk in this session. You stay connected until you leave voice.')}
        </TooltipContent>
      </Tooltip>
    );
  }
  if (call.status === 'connecting') {
    return (
      <Button size="sm" variant="outline" onClick={leaveCall}>
        <Spinner />
        <span className="sr-only @xl:not-sr-only">Joining…</span>
      </Button>
    );
  }
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            size="icon"
            variant={call.muted ? 'destructive' : 'outline'}
            className="size-8"
            aria-label={call.muted ? 'Unmute your microphone' : 'Mute your microphone'}
            aria-pressed={call.muted}
            onClick={() => setMuted(!call.muted)}
          >
            {call.muted ? <MicOff /> : <Mic />}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {call.muted ? 'Unmute your microphone' : 'Mute your microphone'}
        </TooltipContent>
      </Tooltip>
      <Button size="sm" variant="outline" onClick={leaveCall}>
        <PhoneOff />
        <span className="sr-only @xl:not-sr-only">Leave voice</span>
      </Button>
    </>
  );
};

/** Who is in a session's call, from the synced session row: shown where the room is not open. */
export const CallerNames = ({ callers }: { callers: Readonly<Record<string, string>> }) => {
  const names = Object.values(callers);
  if (!names.length) return null;
  return (
    <span className="flex items-center -space-x-1" aria-label={`In voice: ${names.join(', ')}`}>
      {names.slice(0, 3).map((name, i) => (
        <Tooltip key={i}>
          <TooltipTrigger asChild>
            <Avatar className="ring-background size-5 ring-1">
              <AvatarFallback className="text-[10px]">{initials(name)}</AvatarFallback>
            </Avatar>
          </TooltipTrigger>
          <TooltipContent side="right">{name} is talking here</TooltipContent>
        </Tooltip>
      ))}
      {names.length > 3 && <span className="pl-2 text-xs">+{names.length - 3}</span>}
    </span>
  );
};
