import { createMemoryRealtime } from '@clinic-os/station/realtime';
import { describe, expect, it } from 'vitest';
import { createApp } from './index';
import { TvDockDisabledError, type ResolvedTvBoard } from './tv-public-routes';

const CLINIC_ID = '00000000-0000-4000-8000-0000000000a1';
const DEVICE_CODE = 'tv-000000000000400080000000000000a1-abc123def456';

function sampleResolved(overrides?: Partial<ResolvedTvBoard['snapshot']>): ResolvedTvBoard {
  return {
    clinicId: CLINIC_ID,
    snapshot: {
      ok: true,
      deviceCode: DEVICE_CODE,
      clinic: {
        name: 'Arogya Care Clinic',
        slug: 'arogya-care-clinic',
        cabinLabel: 'Cabin 1',
        doctorDisplay: 'Dr. Ananya Sharma',
      },
      settings: {
        showPatientName: false,
        showQrFooter: true,
        qrCheckinPath: '/p/checkin/arogya-care-clinic',
        tokenPrefix: 'A',
      },
      nowServing: {
        token: 'A-14',
        tokenNumber: 14,
        displayName: null,
        cabinLabel: 'Cabin 1',
      },
      nextTokens: [
        { token: 'A-15', tokenNumber: 15, displayName: null },
        { token: 'A-16', tokenNumber: 16, displayName: null },
      ],
      updatedAt: '2026-12-21T10:30:00.000Z',
      ...overrides,
    },
  };
}

describe('public TV board routes (T-044)', () => {
  it('returns 404 for malformed or unknown device codes', async () => {
    const app = createApp({
      publicTv: {
        lookupBoardState: async () => null,
      },
    });
    expect((await app.request('/api/public/tv/bad-code')).status).toBe(404);
    expect((await app.request(`/api/public/tv/${DEVICE_CODE}`)).status).toBe(404);
    expect((await app.request(`/api/public/tv/${DEVICE_CODE}/stream`)).status).toBe(404);
  });

  it('returns 403 DOCK_DISABLED when tv-board dock is turned off', async () => {
    const app = createApp({
      publicTv: {
        lookupBoardState: async () => {
          throw new TvDockDisabledError('disabled');
        },
      },
    });
    const res = await app.request(`/api/public/tv/${DEVICE_CODE}`);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, code: 'DOCK_DISABLED' });
  });

  it('returns non-sensitive board snapshot and streams SSE updates on queue.updated', async () => {
    let tokenNumber = 14;
    const realtime = createMemoryRealtime();
    const app = createApp({
      realtime,
      publicTv: {
        sseHeartbeatMs: 0,
        sseMaxDurationMs: 250,
        lookupBoardState: async () =>
          sampleResolved({
            nowServing: {
              token: `A-${tokenNumber}`,
              tokenNumber,
              displayName: null,
              cabinLabel: 'Cabin 1',
            },
          }),
      },
    });

    const snap = await app.request(`/api/public/tv/${DEVICE_CODE}`);
    expect(snap.status).toBe(200);
    const snapJson = (await snap.json()) as ResolvedTvBoard['snapshot'];
    expect(snapJson.nowServing?.token).toBe('A-14');
    expect(snapJson.nowServing?.displayName).toBeNull();
    expect(snapJson.nextTokens).toHaveLength(2);

    const streamRes = await app.request(`/api/public/tv/${DEVICE_CODE}/stream`);
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get('content-type')).toContain('text/event-stream');

    tokenNumber = 15;
    await realtime.publish(CLINIC_ID, {
      type: 'queue.updated',
      payload: { token_number: 15 },
    });

    const text = await streamRes.text();
    expect(text).toContain('retry: 3000');
    expect(text).toContain('event: board.snapshot');
    expect(text).toContain('"token":"A-14"');
    expect(text).toContain('"token":"A-15"');
  });

  it('ignores broker.streamResponse and filters out non-TV internal clinic events', async () => {
    const realtime = createMemoryRealtime();
    const doLikeBroker = {
      kind: 'durable-object' as const,
      publish: realtime.publish.bind(realtime),
      subscribe: realtime.subscribe.bind(realtime),
      streamResponse: async () =>
        new Response('id: raw-do-leak\nevent: docks.updated\ndata: {}\n\n'),
    };
    const app = createApp({
      realtime: doLikeBroker,
      publicTv: {
        sseHeartbeatMs: 0,
        sseMaxDurationMs: 250,
        lookupBoardState: async () => sampleResolved(),
      },
    });

    const streamRes = await app.request(`/api/public/tv/${DEVICE_CODE}/stream`);
    expect(streamRes.status).toBe(200);
    await realtime.publish(CLINIC_ID, {
      type: 'docks.updated',
      payload: { dockId: 'billing' },
    });
    const text = await streamRes.text();
    expect(text).toContain('event: board.snapshot');
    expect(text).not.toContain('docks.updated');
    expect(text).not.toContain('raw-do-leak');
  });

  it('does not 500 in real mode when DO/Upstash are unconfigured on /stream', async () => {
    const app = createApp({
      publicTv: {
        sseHeartbeatMs: 0,
        sseMaxDurationMs: 120,
        lookupBoardState: async () => sampleResolved(),
      },
    });
    const streamRes = await app.request(`/api/public/tv/${DEVICE_CODE}/stream`);
    expect(streamRes.status).toBe(200);
    expect(await streamRes.text()).toContain('event: board.snapshot');
  });
});
