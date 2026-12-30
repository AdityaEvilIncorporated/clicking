import { describe, expect, it } from 'vitest';
import { createRazorpayProvider } from './razorpay';
import { throughRelay } from './razorpay-relay';

// Made-up keys, no network.
const RELAY = { origin: 'https://app.soma.test', key: 'shared-key' };

function keysThrough(answer: Response) {
  const seen: { url: string; headers: Headers }[] = [];
  const fetch = throughRelay(RELAY, (input, init) => {
    seen.push({ url: String(input), headers: new Headers(init?.headers) });
    return Promise.resolve(answer);
  });
  const provider = createRazorpayProvider({
    live: true,
    keyId: 'rzp_live_x',
    keySecret: 'secret',
    fetch,
  });
  return { seen, state: provider.checkKeys() };
}
const marked = (status: number) =>
  Response.json({ items: [] }, { status, headers: { 'x-soma-relay': 'razorpay' } });

describe('Razorpay through the clinic site', () => {
  it('sends the call to the relay with both keys', async () => {
    const { seen, state } = keysThrough(marked(200));
    expect(await state).toBe('ok');
    expect(seen[0]?.url).toBe('https://app.soma.test/relay/razorpay/orders?count=1');
    expect(seen[0]?.headers.get('x-soma-proxy-key')).toBe('shared-key');
    expect(seen[0]?.headers.get('authorization')).toBe(`Basic ${btoa('rzp_live_x:secret')}`);
  });

  it('tells Razorpay’s own refusal from an answer that is not Razorpay’s', async () => {
    expect(await keysThrough(marked(401)).state).toBe('refused');
    // The relay refused us, or the site has no relay yet and shows its page.
    expect(await keysThrough(new Response('', { status: 403 })).state).toBe('unreachable');
    expect(await keysThrough(new Response('<!doctype html>')).state).toBe('unreachable');
  });

  it('carries nothing to any other address', async () => {
    const fetch = throughRelay(RELAY, () => Promise.resolve(marked(200)));
    await expect(fetch('https://api.razorpay.com.evil.test/v1/orders')).rejects.toThrow('Only');
  });
});
