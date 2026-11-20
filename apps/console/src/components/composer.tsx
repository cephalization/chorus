import { ArrowUp, LogOut, Square, Volume1, Volume2, VolumeX } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from '@/components/ui/input-group';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Slider } from '@/components/ui/slider';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { SPEEDS, setListening, useListening, type RoomState } from '@/lib/room';

/** Volume and speed for this listener only. */
const Listening = () => {
  const { volume, speed } = useListening();
  const Icon = volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <InputGroupButton size="icon-xs" aria-label="Volume and speed">
              <Icon />
            </InputGroupButton>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Volume and speed</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-72">
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="listening-volume">
              Volume
              <span className="text-muted-foreground ml-auto font-normal tabular-nums">
                {Math.round(volume * 100)}%
              </span>
            </FieldLabel>
            <Slider
              id="listening-volume"
              min={0}
              max={1}
              step={0.05}
              value={[volume]}
              onValueChange={([next]) => setListening({ volume: next ?? 1 })}
            />
          </Field>
          <Field>
            <FieldLabel>Speed</FieldLabel>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              className="w-full"
              value={String(speed)}
              onValueChange={(next) => next && setListening({ speed: Number(next) })}
            >
              {SPEEDS.map((s) => (
                <ToggleGroupItem
                  key={s}
                  value={String(s)}
                  className="data-[state=on]:bg-primary/15 data-[state=on]:text-primary flex-1 tabular-nums"
                >
                  {s}×
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <FieldDescription>
              These apply to you only. Other people in the room hear replies at their own settings.
            </FieldDescription>
          </Field>
        </FieldGroup>
      </PopoverContent>
    </Popover>
  );
};

/** Where a joined participant types. Enter sends; Shift+Enter starts a new line. */
export const Composer = ({
  state,
  name,
  replying,
  onSend,
  onInterrupt,
  onLeave,
}: {
  state: RoomState;
  name: string;
  /** A reply is being played in the room. */
  replying: boolean;
  onSend: (text: string) => boolean;
  onInterrupt: () => void;
  onLeave: () => void;
}) => {
  const [text, setText] = useState('');
  const ready = state === 'joined';
  const submit = () => {
    const line = text.trim();
    if (line && onSend(line)) setText('');
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape' && replying) return onInterrupt();
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };
  return (
    <div className="shrink-0 border-t p-4">
      <InputGroup>
        <InputGroupTextarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={
            state === 'lost'
              ? 'Disconnected from the session'
              : ready
                ? 'Type a message'
                : 'Connecting…'
          }
          disabled={!ready}
          maxLength={2000}
          rows={1}
          className="max-h-40 min-h-10"
          aria-label="Message"
          autoFocus
        />
        <InputGroupAddon align="block-end">
          <InputGroupText className="min-w-0 truncate">Joined as {name}</InputGroupText>
          <InputGroupButton
            variant="destructive"
            size="xs"
            className="ml-auto"
            onClick={onInterrupt}
            disabled={!ready || !replying}
            aria-label="Stop the reply"
          >
            <Square />
            Stop
          </InputGroupButton>
          <Listening />
          <Tooltip>
            <TooltipTrigger asChild>
              <InputGroupButton size="icon-xs" onClick={onLeave} aria-label="Leave the session">
                <LogOut />
              </InputGroupButton>
            </TooltipTrigger>
            <TooltipContent>Leave (the session stays open)</TooltipContent>
          </Tooltip>
          <InputGroupButton
            variant="default"
            size="icon-xs"
            className="rounded-full"
            onClick={submit}
            disabled={!ready || !text.trim()}
            aria-label="Send"
          >
            <ArrowUp />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
};
