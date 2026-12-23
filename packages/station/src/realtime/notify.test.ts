import { describe, expect, it } from 'vitest';
import type { RealtimeBroker } from './broker';
import { notifyClinic, realtimeFromEnv } from './notify';

const CLINIC = '00000000-0000-4000-8000-00000000f0c1';
const EVENT = { type: 'queue.updated', payload: {} };

describe('realtimeFromEnv', () => {
  it('uses the Durable Object binding when there is one', () => {
    const REALTIME_HUB = {
      idFromName: () => ({}),
      get: () => ({ fetch: async () => new Response() }),
    };
    expect(realtimeFromEnv({ REALTIME_HUB } as never).kind).toBe('durable-object');
  });

  it('is one shared channel in the process without a binding', async () => {
    const sub = await realtimeFromEnv({}).subscribe(CLINIC);
    await notifyClinic(undefined, CLINIC, EVENT);
    const next = await sub[Symbol.asyncIterator]().next();
    expect((next.value as { type: string }).type).toBe('queue.updated');
    sub.close();
  });
});

describe('notifyClinic', () => {
  it('never throws, because the work it reports is already saved', async () => {
    const down = { publish: () => Promise.reject(new Error('down')) } as unknown as RealtimeBroker;
    await expect(notifyClinic({}, CLINIC, EVENT, down)).resolves.toBeUndefined();
    await expect(
      notifyClinic({ REALTIME_PROVIDER: 'nope' }, CLINIC, EVENT),
    ).resolves.toBeUndefined();
  });
});
