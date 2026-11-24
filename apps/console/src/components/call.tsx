import { Mic, MicOff, Phone, PhoneOff } from 'lucide-react';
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

/** Join, mute and leave for one session's voice call. */
export const CallControls = ({ sessionId }: { sessionId: string }) => {
  const call = useCall();
  const { voice } = useRoomInfo(sessionId);
  const here = call.sessionId === sessionId;
  if (!here || call.status === 'idle') {
    const unsupported = voiceSupport();
    const button = (
      <Button
        size="sm"
        variant={voice.length ? 'default' : 'outline'}
        disabled={unsupported !== undefined}
        onClick={() => {
          // Audio may only start from a click; this is the click.
          unlockAudio();
          void joinCall(sessionId);
        }}
      >
        <Phone />
        {/* The name stays for screen readers when a narrow pane shows only the icon. */}
        <span className="sr-only @xl:not-sr-only">
          {voice.length ? 'Join voice' : 'Start voice'}
        </span>
      </Button>
    );
    return unsupported ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={0}>{button}</span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-64">
          {unsupported}
        </TooltipContent>
      </Tooltip>
    ) : (
      button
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
