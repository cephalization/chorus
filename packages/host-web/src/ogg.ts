/**
 * How long an Ogg Opus clip plays, in milliseconds: the last page's granule position counts
 * 48 kHz samples from the start, less the pre-skip declared in the OpusHead packet.
 */
export const oggOpusDurationMs = (ogg: Uint8Array): number => {
  const view = new DataView(ogg.buffer, ogg.byteOffset, ogg.byteLength);
  const isPage = (i: number) =>
    ogg[i] === 0x4f && ogg[i + 1] === 0x67 && ogg[i + 2] === 0x67 && ogg[i + 3] === 0x53;
  let last = -1;
  for (let i = ogg.length - 27; i >= 0; i--) {
    if (isPage(i)) {
      last = i;
      break;
    }
  }
  if (last < 0) return 0;
  const granule = Number(view.getBigInt64(last + 6, true));
  if (granule <= 0) return 0;
  // The first page holds OpusHead right after its 27-byte header and one lacing byte.
  const head = isPage(0) ? 28 : -1;
  const preSkip =
    head > 0 && ogg.length > head + 12 && ogg[head] === 0x4f ? view.getUint16(head + 10, true) : 0;
  return Math.max(0, ((granule - preSkip) / 48_000) * 1000);
};
