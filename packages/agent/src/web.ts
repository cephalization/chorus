import { lookup } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Config, Context, Data, Effect, Layer } from 'effect';
import { NodeHtmlMarkdown } from 'node-html-markdown';
import { Agent, fetch as webFetch } from 'undici';

export class WebError extends Data.TaggedError('WebError')<{ readonly reason: string }> {}

/** Addresses a public web page never lives at: loopback, private, link-local, reserved. */
const internal = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  internal.addSubnet(net, bits, 'ipv4');
}
for (const [net, bits] of [
  ['::', 127], // :: and ::1
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  internal.addSubnet(net, bits, 'ipv6');
}

export const isInternalAddress = (address: string): boolean => {
  const mapped = address.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  if (mapped) return internal.check(mapped, 'ipv4');
  const family = isIP(address);
  return family === 0 || internal.check(address, family === 6 ? 'ipv6' : 'ipv4');
};

export type Page = {
  /** Where the content came from after redirects. */
  readonly url: string;
  readonly contentType: string;
  readonly text: string;
  readonly truncated: boolean;
};

const MAX_BYTES = 3 * 1024 * 1024;
const MAX_REDIRECTS = 8;

/** Read at most `MAX_BYTES` of a response body. */
const boundedText = async (body: AsyncIterable<Uint8Array> | null) => {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (body) {
    for await (const chunk of body) {
      chunks.push(chunk);
      size += chunk.byteLength;
      if (size >= MAX_BYTES) break;
    }
  }
  return Buffer.concat(chunks).toString('utf8');
};

/**
 * Fetch a public web page as Markdown. It runs in the runtime's own process, which sits next
 * to private services, so it refuses every address that is not public: the check happens when
 * the connection is made (after DNS, on every redirect), not on the URL's text.
 */
export class WebFetch extends Context.Service<
  WebFetch,
  { readonly fetch: (url: string) => Effect.Effect<Page, WebError> }
>()('@chorus/agent/WebFetch') {
  static readonly layer = Layer.effect(
    WebFetch,
    Effect.gen(function* () {
      const maxChars = yield* Config.Int('WEB_FETCH_MAX_CHARS').pipe(Config.withDefault(40_000));
      const timeoutMs = yield* Config.Int('WEB_FETCH_TIMEOUT_MS').pipe(Config.withDefault(30_000));
      // Tests fetch from a local server.
      const allowInternal = yield* Config.Boolean('WEB_FETCH_ALLOW_INTERNAL').pipe(
        Config.withDefault(false),
      );
      const guard = (address: string) => {
        if (!allowInternal && isInternalAddress(address)) {
          throw new Error(`${address} is not a public address`);
        }
      };
      const dispatcher = new Agent({
        connect: {
          lookup: (hostname, options, callback) =>
            lookup(hostname, { ...options, all: true }, (error, addresses) => {
              if (error) return callback(error, []);
              try {
                for (const a of addresses) guard(a.address);
              } catch (refused) {
                return callback(refused as NodeJS.ErrnoException, []);
              }
              callback(null, addresses);
            }),
        },
      });
      yield* Effect.addFinalizer(() => Effect.promise(() => dispatcher.close()));
      const markdown = new NodeHtmlMarkdown({
        ignore: ['script', 'style', 'noscript', 'iframe', 'svg'],
      });

      return WebFetch.of({
        fetch: (input) =>
          Effect.tryPromise({
            try: async (signal) => {
              let url = new URL(input);
              const abort = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
              for (let hop = 0; ; hop++) {
                if (url.protocol !== 'http:' && url.protocol !== 'https:') {
                  throw new Error(`only http and https URLs can be fetched, not ${url.protocol}`);
                }
                // Literal addresses skip DNS, so they are checked here.
                const host = url.hostname.replace(/^\[|\]$/g, '');
                if (isIP(host)) guard(host);
                const res = await webFetch(url, {
                  dispatcher,
                  redirect: 'manual',
                  signal: abort,
                  headers: {
                    'user-agent': 'Mozilla/5.0 (compatible; voice-agent-research/1.0)',
                    accept: 'text/markdown;q=1.0, text/plain;q=0.9, text/html;q=0.8, */*;q=0.1',
                  },
                });
                const location = res.headers.get('location');
                if (res.status >= 300 && res.status < 400 && location) {
                  await res.body?.cancel();
                  if (hop >= MAX_REDIRECTS) throw new Error('too many redirects');
                  url = new URL(location, url);
                  continue;
                }
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const contentType = res.headers.get('content-type') ?? '';
                if (
                  !/^(text\/|application\/(json|xml|xhtml|javascript|ld\+json))/i.test(
                    contentType,
                  ) &&
                  contentType
                ) {
                  await res.body?.cancel();
                  throw new Error(`cannot read ${contentType.split(';')[0]} as text`);
                }
                const raw = await boundedText(res.body);
                const text = /html/i.test(contentType) ? markdown.translate(raw) : raw;
                return {
                  url: url.toString(),
                  contentType: contentType.split(';')[0] ?? '',
                  text: text.slice(0, maxChars),
                  truncated: text.length > maxChars || raw.length >= MAX_BYTES,
                };
              }
            },
            catch: (e) => {
              const cause =
                e instanceof Error && e.cause instanceof Error ? `: ${e.cause.message}` : '';
              return new WebError({
                reason: `${e instanceof Error ? e.message : String(e)}${cause}`,
              });
            },
          }).pipe(Effect.withSpan('web.fetch', { attributes: { 'input.value': input } })),
      });
    }),
  );
}
