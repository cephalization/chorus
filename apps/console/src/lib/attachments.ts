/**
 * Images a person sends with a typed line: picked, pasted or dropped. Each is made small
 * enough for a worker to look at (its `view_image` reads up to 4 MB), uploaded to the session's
 * own folder under /files, and named in the line that is sent.
 */
import { MAX_ATTACHMENTS } from '@chorus/host-web/protocol';
import { putFile } from './files.ts';

export { MAX_ATTACHMENTS };

/** The formats a worker's `view_image` reads. */
const EXTENSION: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};
export const IMAGE_ACCEPT = Object.keys(EXTENSION).join(',');

const MAX_BYTES = 3_500_000;
/** The longest side an image is sent at: a screenshot of a large display stays readable. */
const MAX_SIDE = 2400;

/** An image waiting to be sent: what will be uploaded, and an address to draw it from. */
export type Draft = {
  readonly id: string;
  readonly name: string;
  readonly blob: Blob;
  readonly url: string;
};

const draft = (name: string, blob: Blob): Draft => ({
  id: crypto.randomUUID(),
  name,
  blob,
  url: URL.createObjectURL(blob),
});

export const discard = (drafts: ReadonlyArray<Draft>) => {
  for (const d of drafts) URL.revokeObjectURL(d.url);
};

/** The image files among what was dropped or pasted. */
export const imagesIn = (data: DataTransfer | null): File[] =>
  [...(data?.files ?? [])].filter((file) => file.type.startsWith('image/'));

const megabytes = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;

/**
 * One file as a draft. An image that is too large in bytes or in pixels is drawn smaller; a
 * moving GIF cannot be, so one over the limit is refused. Fails with a sentence for the person.
 */
export const prepare = async (file: File): Promise<Draft> => {
  const name = file.name || 'image';
  if (!EXTENSION[file.type]) {
    throw new Error(`${name} cannot be attached: only PNG, JPEG, GIF and WebP images can.`);
  }
  if (file.type === 'image/gif') {
    if (file.size > MAX_BYTES) {
      throw new Error(
        `${name} is ${megabytes(file.size)}; a GIF can be at most ${megabytes(MAX_BYTES)}.`,
      );
    }
    return draft(name, file);
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(`${name} could not be read as an image.`);
  }
  const longest = Math.max(bitmap.width, bitmap.height);
  if (file.size <= MAX_BYTES && longest <= MAX_SIDE) {
    bitmap.close();
    return draft(name, file);
  }
  const scale = Math.min(1, MAX_SIDE / longest);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const encode = (type: string, quality?: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  // PNG keeps the text of a screenshot sharp; JPEG when that is still too large.
  for (const [type, quality] of [
    ['image/png', undefined],
    ['image/jpeg', 0.85],
    ['image/jpeg', 0.6],
  ] as const) {
    const blob = await encode(type, quality);
    if (blob && blob.size <= MAX_BYTES) {
      return draft(name.replace(/\.[^.]*$/, '') + `.${EXTENSION[type]}`, blob);
    }
  }
  throw new Error(`${name} is too large to attach, even made smaller.`);
};

/** Upload drafts to the session's folder; the paths to name in the line, in order. */
export const upload = async (sessionId: string, drafts: ReadonlyArray<Draft>) => {
  const stamp = Date.now().toString(36);
  const paths: string[] = [];
  for (const [i, d] of drafts.entries()) {
    const extension = EXTENSION[d.blob.type] ?? 'png';
    // The check for credentials is for text people type in; these are pictures.
    const written = await putFile(
      `files/${sessionId}/${stamp}-${i + 1}.${extension}`,
      d.blob,
      true,
    );
    paths.push(written.path);
  }
  return paths;
};

/** What a line of images alone reads as in the transcript (the runtime writes the same). */
export const imagesOnly = (count: number) => (count === 1 ? '(an image)' : `(${count} images)`);
