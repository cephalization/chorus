import { ArrowUp, ImagePlus, Square, Volume1, Volume2, VolumeX, X } from 'lucide-react';
import { useRef, useState, type KeyboardEvent } from 'react';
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
import { useCompact } from '@/hooks/use-layout';
import { IMAGE_ACCEPT, MAX_ATTACHMENTS, imagesIn, type Draft } from '@/lib/attachments';
import { Spinner } from '@/components/ui/spinner';
import { SPEEDS, setListening, useListening, type RoomState } from '@/lib/room';
import { cn } from '@/lib/utils';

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

/**
 * Where someone in the room types. Enter sends; Shift+Enter starts a new line. Images are
 * attached with the button, or by pasting one into the box; they are shown above it until sent.
 */
export const Composer = ({
  state,
  name,
  replying,
  images,
  error,
  onImages,
  onRemoveImage,
  onSend,
  onInterrupt,
}: {
  state: RoomState;
  name: string;
  /** A reply is being played in the room. */
  replying: boolean;
  /** Images that will go with the next line. */
  images: ReadonlyArray<Draft>;
  /** Why an image could not be attached or the line could not be sent. */
  error?: string | undefined;
  onImages: (files: File[]) => void;
  onRemoveImage: (id: string) => void;
  /** Send the line with the images; false when it was not sent, and the text is then kept. */
  onSend: (text: string) => boolean | Promise<boolean>;
  onInterrupt: () => void;
}) => {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const ready = state === 'joined';
  // With little room (a phone, or a short window) the box is one row with its buttons at the
  // end, and the name under it is left out: the transcript keeps the height.
  const compact = useCompact();
  const submit = () => {
    const line = text.trim();
    if ((!line && images.length === 0) || sending) return;
    const sent = onSend(line);
    if (typeof sent === 'boolean') return void (sent && setText(''));
    // Images are uploaded first: the text stays until the line has gone.
    setSending(true);
    void sent.then(
      (ok) => {
        setSending(false);
        if (ok) setText('');
      },
      () => setSending(false),
    );
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape' && replying) return onInterrupt();
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };
  return (
    <div className={cn('shrink-0 border-t', compact ? 'p-2' : 'p-4')}>
      {images.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-2" aria-label="Images to send">
          {images.map((image) => (
            <li key={image.id} className="relative">
              <img
                src={image.url}
                alt={image.name}
                title={image.name}
                className="bg-muted size-16 rounded-md border object-cover"
              />
              <button
                type="button"
                aria-label={`Remove ${image.name}`}
                disabled={sending}
                onClick={() => onRemoveImage(image.id)}
                className="bg-background text-foreground hover:bg-muted focus-visible:ring-ring/50 absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border outline-none focus-visible:ring-[3px]"
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="text-stop mb-2 text-xs">{error}</p>}
      <input
        ref={picker}
        type="file"
        accept={IMAGE_ACCEPT}
        multiple
        hidden
        onChange={(event) => {
          onImages([...(event.target.files ?? [])]);
          event.target.value = '';
        }}
      />
      <InputGroup>
        <InputGroupTextarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          onPaste={(event) => {
            const pasted = imagesIn(event.clipboardData);
            if (!pasted.length) return;
            event.preventDefault();
            onImages(pasted);
          }}
          placeholder={
            state === 'lost'
              ? 'Reconnecting to the session…'
              : ready
                ? 'Type a message'
                : 'Connecting…'
          }
          disabled={!ready}
          maxLength={2000}
          rows={1}
          className={cn('min-h-10', compact ? 'max-h-24' : 'max-h-40')}
          aria-label="Message"
          // The phone keyboard's return key reads "send".
          enterKeyHint="send"
        />
        <InputGroupAddon align={compact ? 'inline-end' : 'block-end'}>
          {!compact && <InputGroupText className="min-w-0 truncate">{name}</InputGroupText>}
          {(!compact || replying) && (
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
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <InputGroupButton
                size="icon-xs"
                aria-label="Attach images"
                disabled={!ready || sending || images.length >= MAX_ATTACHMENTS}
                onClick={() => picker.current?.click()}
              >
                <ImagePlus />
              </InputGroupButton>
            </TooltipTrigger>
            <TooltipContent>
              Attach images. You can also paste one, or drop them on the conversation.
            </TooltipContent>
          </Tooltip>
          <Listening />
          <InputGroupButton
            variant="default"
            size={compact ? 'icon-sm' : 'icon-xs'}
            className="rounded-full"
            onClick={submit}
            disabled={!ready || sending || (!text.trim() && images.length === 0)}
            aria-label="Send"
          >
            {sending ? <Spinner /> : <ArrowUp />}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
};
