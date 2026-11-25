/**
 * Minimal Ogg Opus muxer (RFC 7845): raw Opus packets → an .opus file any decoder
 * (ffmpeg, Whisper-compatible STT servers) accepts. One packet per page; simple and robust.
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

/** Ogg's CRC-32: polynomial 0x04c11db7, unreflected, zero init, no final xor. */
export const oggCrc = (data: Uint8Array): number => {
  let crc = 0;
  for (const b of data) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ b) & 0xff]!) >>> 0;
  return crc;
};

/** Samples (at 48 kHz) in one Opus packet, from its TOC byte (RFC 6716 §3.1). */
export const opusPacketSamples = (pkt: Uint8Array): number => {
  if (pkt.length === 0) return 0;
  const toc = pkt[0]!;
  const config = toc >> 3;
  const frameMs =
    config < 12
      ? [10, 20, 40, 60][config & 3]!
      : config < 16
        ? [10, 20][config & 1]!
        : [2.5, 5, 10, 20][config & 3]!;
  const code = toc & 3;
  const frames = code === 0 ? 1 : code < 3 ? 2 : (pkt[1] ?? 0) & 0x3f;
  return Math.round(frameMs * 48 * frames);
};

const page = (
  serial: number,
  seq: number,
  granule: bigint,
  flags: number,
  packet: Uint8Array,
): Uint8Array => {
  const lacing: number[] = [];
  let n = packet.length;
  while (n >= 255) {
    lacing.push(255);
    n -= 255;
  }
  lacing.push(n);
  const header = new Uint8Array(27 + lacing.length);
  const view = new DataView(header.buffer);
  header.set([0x4f, 0x67, 0x67, 0x53], 0); // "OggS"
  header[4] = 0;
  header[5] = flags;
  view.setBigInt64(6, granule, true);
  view.setUint32(14, serial, true);
  view.setUint32(18, seq, true);
  header[26] = lacing.length;
  header.set(lacing, 27);
  const out = new Uint8Array(header.length + packet.length);
  out.set(header, 0);
  out.set(packet, header.length);
  new DataView(out.buffer).setUint32(22, oggCrc(out), true);
  return out;
};

const ascii = (s: string) => new TextEncoder().encode(s);

export const muxOggOpus = (
  packets: ReadonlyArray<Uint8Array>,
  opts: { channels?: number; serial?: number } = {},
): Uint8Array => {
  const channels = opts.channels ?? 2;
  const serial = opts.serial ?? 0x6e696768; // "nigh"
  const head = new Uint8Array(19);
  const hv = new DataView(head.buffer);
  head.set(ascii('OpusHead'), 0);
  head[8] = 1; // version
  head[9] = channels;
  hv.setUint16(10, 0, true); // pre-skip
  hv.setUint32(12, 48000, true); // input sample rate (informational)
  hv.setInt16(16, 0, true); // output gain
  head[18] = 0; // mapping family 0 (mono/stereo)
  const vendor = ascii('chorus');
  const tags = new Uint8Array(8 + 4 + vendor.length + 4);
  tags.set(ascii('OpusTags'), 0);
  new DataView(tags.buffer).setUint32(8, vendor.length, true);
  tags.set(vendor, 12);

  const pages: Uint8Array[] = [page(serial, 0, 0n, 0x02, head), page(serial, 1, 0n, 0, tags)];
  let granule = 0n;
  packets.forEach((pkt, i) => {
    granule += BigInt(opusPacketSamples(pkt));
    pages.push(page(serial, i + 2, granule, i === packets.length - 1 ? 0x04 : 0, pkt));
  });
  const total = pages.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of pages) {
    out.set(p, off);
    off += p.length;
  }
  return out;
};
