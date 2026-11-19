import { Data, Effect } from 'effect';

export class UpstreamError extends Data.TaggedError('UpstreamError')<{
  readonly service: string;
  readonly reason: string;
}> {}

/** fetch() as an interruptible Effect; non-2xx becomes UpstreamError. */
export const fetchOk = (service: string, url: string, init: RequestInit, timeoutMs: number) =>
  Effect.tryPromise({
    try: async (signal) => {
      const res = await fetch(url, {
        ...init,
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      });
      if (!res.ok) {
        const body = (await res.text().catch(() => '')).slice(0, 300);
        throw new Error(`HTTP ${res.status} ${body}`);
      }
      return res;
    },
    catch: (e) =>
      new UpstreamError({ service, reason: e instanceof Error ? e.message : String(e) }),
  });

export const bearer = (key: string | undefined): Record<string, string> =>
  key ? { authorization: `Bearer ${key}` } : {};
