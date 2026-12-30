import type { FetchLike } from '../ai/types';

/** Our own server's way to Razorpay. Set by apps/api/src/node.ts only, never saved or typed. */
export interface RazorpayRelay {
  /** The clinic site, which holds the relay (infra/deploy/pages-site.mjs). */
  origin: string;
  /** The key that the server shares with its sites. */
  key: string;
}

const RAZORPAY = 'https://api.razorpay.com/v1/';

/**
 * Our server has IPv6 only and Razorpay has IPv4 only (T-180), so its calls go through the clinic
 * site on Cloudflare, which has both. An answer without the relay's mark is not Razorpay's: the
 * site may be on an older version, or may have refused us. It then counts as no answer.
 */
export function throughRelay(
  relay: RazorpayRelay,
  fetch: FetchLike = (input, init) => globalThis.fetch(input, init),
): FetchLike {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(RAZORPAY)) throw new Error('Only Razorpay is reached this way');
    const headers = new Headers(init?.headers);
    headers.set('x-soma-proxy-key', relay.key);
    const res = await fetch(`${relay.origin}/relay/razorpay/${url.slice(RAZORPAY.length)}`, {
      ...init,
      headers,
      redirect: 'manual',
    });
    if (res.headers.get('x-soma-relay') !== 'razorpay') {
      await res.body?.cancel();
      throw new Error('The relay did not answer');
    }
    return res;
  };
}
