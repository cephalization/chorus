import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import prism from 'prism-media';
import { describe, expect, it } from 'vite-plus/test';
import { muxOggOpus, oggCrc, opusPacketSamples } from '../src/ogg.ts';

const demux = (bytes: Uint8Array) =>
  new Promise<Buffer[]>((resolve, reject) => {
    const out: Buffer[] = [];
    Readable.from([Buffer.from(bytes)])
      .pipe(new prism.opus.OggDemuxer())
      .on('data', (p: Buffer) => out.push(p))
      .on('end', () => resolve(out))
      .on('error', reject);
  });

describe('ogg opus muxer', () => {
  it('computes the Ogg CRC', () => {
    // CRC-32/MPEG-2 style (no reflection, init 0, xorout 0) of "123456789" is 0x89a1897f.
    expect(oggCrc(new TextEncoder().encode('123456789'))).toBe(0x89a1897f);
  });

  it('reads packet durations from the TOC byte', () => {
    expect(opusPacketSamples(Uint8Array.from([0xfc, 0, 0]))).toBe(960); // CELT 20ms, 1 frame
    expect(opusPacketSamples(Uint8Array.from([0xf8, 0xff, 0xfe]))).toBe(960); // Discord silence
    expect(opusPacketSamples(Uint8Array.from([0x18]))).toBe(2880); // SILK 60ms, 1 frame
    expect(opusPacketSamples(Uint8Array.from([0xfb, 0x03]))).toBe(2880); // code 3: 3 x 20ms
  });

  it('round-trips packets through a real demuxer', async () => {
    const packets = Array.from({ length: 30 }, (_, i) =>
      Uint8Array.from([0xfc, ...Array.from({ length: 10 + i * 13 }, (_, j) => (i + j) & 0xff)]),
    );
    const out = await demux(muxOggOpus(packets));
    expect(out.map((b) => [...b])).toEqual(packets.map((p) => [...p]));
  });

  it('re-muxes a real fiato Ogg Opus file losslessly', async () => {
    const fixture = new URL('./fixtures/hello.ogg', import.meta.url);
    const packets = await demux(readFileSync(fixture));
    expect(packets.length).toBeGreaterThan(10);
    const again = await demux(muxOggOpus(packets));
    expect(again.map((b) => b.length)).toEqual(packets.map((b) => b.length));
  });
});
