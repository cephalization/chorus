import { Stream } from 'effect';

/** Text deltas → complete sentences as soon as they're finished (first one fast). */
export const sentences = <E>(deltas: Stream.Stream<string, E>): Stream.Stream<string, E> => {
  let buf = '';
  const boundary = /^(.*?[.!?…]+["')\]]*)(\s+|$)|^(.*?)\n+/s;
  const take = (final: boolean) => {
    const out: string[] = [];
    for (;;) {
      const m = boundary.exec(buf);
      if (!m) break;
      // A trailing "." at the very end of the buffer may be "3." of "3.5": wait for more.
      if (!final && m[2] === '' && m[1] !== undefined) break;
      const s = (m[1] ?? m[3] ?? '').trim();
      buf = buf.slice(m[0].length);
      if (s) out.push(s);
    }
    if (final && buf.trim()) out.push(buf.trim());
    if (final) buf = '';
    return out;
  };
  return deltas.pipe(
    Stream.flatMap((d) => {
      buf += d;
      return Stream.fromIterable(take(false));
    }),
    Stream.concat(Stream.suspend(() => Stream.fromIterable(take(true)))),
  );
};

/** Strip things TTS would read literally. */
export const speakable = (s: string) =>
  s
    .replace(/[*_#`~>|]/g, '')
    .replace(/\[(.*?)\]\((.*?)\)/g, '$1')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Has at least one letter or digit, i.e. something a voice can actually say. */
export const hasWords = (s: string) => /[\p{L}\p{N}]/u.test(s);

/** Discord pads the end of every transmission with 0xF8 0xFF 0xFE silence frames. */
export const isSilenceFrame = (pkt: Uint8Array) =>
  pkt.length <= 3 && pkt[0] === 0xf8 && pkt[1] === 0xff && pkt[2] === 0xfe;

/** What STT tends to "hear" in short noise (breath, keyboard, echo of the agent). */
export const isFiller = (text: string) =>
  /^(ok(ay)?|yeah|yep|yes|uh+|um+|mm+|hm+|huh|oh|ah|right|sure|thanks?( you)?|bye|wow)[.!?,]*$/i.test(
    text.trim(),
  );

/** Words of `heard` that also appear in what the agent recently said, as a fraction. */
export const echoRatio = (heard: string, agentSaid: string) => {
  const words = (t: string) => t.toLowerCase().match(/[a-z0-9']+/g) ?? [];
  const said = new Set(words(agentSaid));
  const h = words(heard);
  if (!h.length || !said.size) return 0;
  return h.filter((w) => said.has(w)).length / h.length;
};
