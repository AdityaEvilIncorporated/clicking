import type { FetchLike } from './types';

export interface RecordedRequest {
  url: string;
  init: RequestInit | undefined;
}

/** A fake fetch that records requests and answers from a handler. Never touches the network. */
export function fakeFetch(handler: (req: RecordedRequest) => Response | Promise<Response>): {
  fetch: FetchLike;
  calls: RecordedRequest[];
} {
  const calls: RecordedRequest[] = [];
  const fetch: FetchLike = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const req = { url, init };
    calls.push(req);
    return handler(req);
  };
  return { fetch, calls };
}

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** generateContent response whose text part is `text`. */
export const geminiText = (text: string): Response =>
  json({ candidates: [{ content: { parts: [{ text }] } }] });

/** Synthetic Opus bytes (not real audio). */
export const SYNTH_AUDIO = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8]);
