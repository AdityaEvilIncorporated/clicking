import { createMemoryStorage, type ObjectStorage } from '@clinic-os/station/storage';
import { describe, expect, it } from 'vitest';
import {
  aliveMarkerKey,
  AUDIO_ROOT,
  bundleKey,
  finishedMarkerKey,
  parseAudioKey,
} from '../api/keys';
import type { SweepAudit } from '../api/repo';
import { FINISH_GRACE_MS, IDLE_MS, MAX_SESSIONS_PER_SWEEP, runSweep } from '../api/wipe';
import { CLINIC_A, SESSION, finish, harness, putChunk } from './helpers';

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 21, 4, 30);
const S2 = '00000000-0000-4000-8000-00000005e552';

function recordingAudit() {
  const calls: { sessionId: string; reason: string; objects: number }[] = [];
  const audit: SweepAudit = {
    recordSweep: (i) => {
      calls.push({ sessionId: i.sessionId, reason: i.reason, objects: i.objects });
      return Promise.resolve(true);
    },
  };
  return { audit, calls };
}

/** Storage whose deletes fail until `ok` is set (a GCS outage during the Finish request). */
function flaky(inner: ObjectStorage) {
  const state = { ok: false };
  const s: ObjectStorage = {
    kind: 'flaky',
    put: (k, b, o) => inner.put(k, b, o),
    get: (k) => inner.get(k),
    head: (k) => inner.head(k),
    list: (p) => inner.list(p),
    delete: (k) => (state.ok ? inner.delete(k) : Promise.reject(new Error('gcs 503'))),
  };
  return { storage: s, state };
}

describe('cron sweeper: the 5-minute wipe', () => {
  it('an object older than 5 min after Finish never survives a sweeper run', async () => {
    // A Finish whose immediate delete failed: the bundle and the Finish marker are left behind.
    const { storage, state } = flaky(createMemoryStorage());
    const h = harness({ storage });
    await putChunk(h, 0);
    await putChunk(h, 1);
    expect((await finish(h, [0, 1])).status).toBe(200);
    // Both bundles (deleting the replaced one failed too) and the marker.
    expect((await storage.list(AUDIO_ROOT)).length).toBe(3);
    state.ok = true;

    // Every cron minute from Finish onwards; by Finish + 5 min nothing may remain.
    const finishedAt = h.clock.t;
    let goneAt: number | null = null;
    for (let m = 0; m <= 5; m += 1) {
      await runSweep({ storage, audit: h.store.sweepAudit, now: () => finishedAt + m * MIN });
      if (goneAt === null && (await storage.list(AUDIO_ROOT)).length === 0) goneAt = m;
    }
    expect(goneAt).not.toBeNull();
    expect(goneAt).toBeLessThanOrEqual(5);
    expect(await storage.list(AUDIO_ROOT)).toEqual([]);
  });

  it('leaves audio alone inside the grace window (extraction may still be reading it)', async () => {
    const storage = createMemoryStorage();
    await storage.put(bundleKey(CLINIC_A, SESSION, T0 - 30_000), 'x');
    await storage.put(finishedMarkerKey(CLINIC_A, SESSION, T0), '');
    const { audit, calls } = recordingAudit();
    const r = await runSweep({ storage, audit, now: () => T0 + FINISH_GRACE_MS - 1 });
    expect(r).toMatchObject({ wiped: 0, pending: 1 });
    expect(calls).toEqual([]);
    const r2 = await runSweep({ storage, audit, now: () => T0 + FINISH_GRACE_MS });
    expect(r2).toMatchObject({ wiped: 1, objects: 1 });
    expect(calls).toEqual([{ sessionId: SESSION, reason: 'sweeper_finished', objects: 1 }]);
    expect(await storage.list(AUDIO_ROOT)).toEqual([]);
  });

  it('wipes unfinished audio ≤ 5 min after the last upload (idle rule is 4 min + 1-min cron)', async () => {
    expect(IDLE_MS + MIN).toBeLessThanOrEqual(5 * MIN);
  });

  it('an alive marker keeps an open session; it is swept 4 min after the last keepalive', async () => {
    const storage = createMemoryStorage();
    await storage.put(bundleKey(CLINIC_A, SESSION, T0), 'x');
    await storage.put(aliveMarkerKey(CLINIC_A, SESSION, T0 + 10 * MIN), '');
    const { audit, calls } = recordingAudit();
    expect(
      (await runSweep({ storage, audit, now: () => T0 + 10 * MIN + IDLE_MS - 1 })).pending,
    ).toBe(1);
    await runSweep({ storage, audit, now: () => T0 + 10 * MIN + IDLE_MS });
    expect(calls).toEqual([{ sessionId: SESSION, reason: 'sweeper_idle', objects: 1 }]);
    expect(await storage.list(AUDIO_ROOT)).toEqual([]);
  });

  it('when capped, wipes the oldest due sessions first', async () => {
    const storage = createMemoryStorage();
    const ids = Array.from(
      { length: 4 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    );
    // Written newest-first so list order (lexicographic by id) disagrees with age.
    for (const [i, id] of ids.entries()) {
      await storage.put(bundleKey(CLINIC_A, id, T0), 'x');
      await storage.put(finishedMarkerKey(CLINIC_A, id, T0 - i * MIN), '');
    }
    const { audit, calls } = recordingAudit();
    const r = await runSweep({ storage, audit, now: () => T0 + 10 * MIN, maxSessions: 2 });
    expect(r).toMatchObject({ wiped: 2, deferred: 2 });
    expect(calls.map((c) => c.sessionId)).toEqual([ids[3], ids[2]]);
  });

  it('keeps an active recording and wipes it once idle (abandoned tab)', async () => {
    const storage = createMemoryStorage();
    await storage.put(bundleKey(CLINIC_A, SESSION, T0), 'x');
    const { audit, calls } = recordingAudit();
    expect((await runSweep({ storage, audit, now: () => T0 + IDLE_MS - 1 })).pending).toBe(1);
    await runSweep({ storage, audit, now: () => T0 + IDLE_MS });
    expect(calls).toEqual([{ sessionId: SESSION, reason: 'sweeper_idle', objects: 1 }]);
    expect(await storage.list(AUDIO_ROOT)).toEqual([]);
  });

  it('deletes files it did not write: unknown names in a session folder and strays', async () => {
    const storage = createMemoryStorage();
    await storage.put(`scribe-audio/${CLINIC_A}/${SESSION}/something.webm`, 'x');
    await storage.put('scribe-audio/loose-file.webm', 'x');
    const { audit, calls } = recordingAudit();
    const r = await runSweep({ storage, audit, now: () => T0 });
    expect(r).toMatchObject({ strays: 1, objects: 1 });
    expect(calls[0]).toMatchObject({ reason: 'orphan', objects: 1 });
    expect(await storage.list(AUDIO_ROOT)).toEqual([]);
  });

  it('deletes the audio even with the database down, and audits on a later run', async () => {
    const storage = createMemoryStorage();
    await storage.put(bundleKey(CLINIC_A, SESSION, T0), 'x');
    let dbUp = false;
    const calls: string[] = [];
    const audit: SweepAudit = {
      recordSweep: (i) => {
        if (!dbUp) return Promise.reject(new Error('connection refused'));
        calls.push(i.reason);
        return Promise.resolve(true);
      },
    };
    const r = await runSweep({ storage, audit, now: () => T0 + IDLE_MS });
    expect(r).toMatchObject({ objects: 1, auditErrors: 1 });
    const left = await storage.list(AUDIO_ROOT);
    expect(left.map((k) => parseAudioKey(k)?.kind)).toEqual(['swept']); // a marker, no audio
    dbUp = true;
    const r2 = await runSweep({ storage, audit, now: () => T0 + IDLE_MS + MIN });
    expect(r2).toMatchObject({ auditErrors: 0 });
    expect(calls).toEqual(['sweeper_idle']);
    expect(await storage.list(AUDIO_ROOT)).toEqual([]);
  });

  it('caps the work per run (Workers Free subrequest limit) and finishes on the next', async () => {
    const storage = createMemoryStorage();
    const ids = Array.from(
      { length: MAX_SESSIONS_PER_SWEEP + 3 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    );
    for (const id of ids) {
      await storage.put(bundleKey(CLINIC_A, id, T0), 'x');
      await storage.put(finishedMarkerKey(CLINIC_A, id, T0), '');
    }
    const { audit } = recordingAudit();
    const r = await runSweep({ storage, audit, now: () => T0 + 4 * MIN });
    expect(r).toMatchObject({ wiped: MAX_SESSIONS_PER_SWEEP, deferred: 3 });
    await runSweep({ storage, audit, now: () => T0 + 5 * MIN });
    expect(await storage.list(AUDIO_ROOT)).toEqual([]);
  });

  it('counts refusals from the database without keeping the audio', async () => {
    const storage = createMemoryStorage();
    await storage.put(bundleKey(CLINIC_A, S2, T0), 'x');
    await storage.put(finishedMarkerKey(CLINIC_A, S2, T0), '');
    const r = await runSweep({
      storage,
      audit: { recordSweep: () => Promise.resolve(false) },
      now: () => T0 + 4 * MIN,
    });
    expect(r).toMatchObject({ objects: 1, auditRefused: 1 });
    expect(await storage.list(AUDIO_ROOT)).toEqual([]);
  });

  it('memory sweep audit mirrors the SQL rule: refuses a live recording, audits a finished one', async () => {
    const h = harness();
    await putChunk(h, 0);
    const live = await h.store.sweepAudit.recordSweep({
      clinicId: CLINIC_A,
      sessionId: SESSION,
      reason: 'orphan',
      objects: 1,
    });
    expect(live).toBe(false);
    h.clock.t += 20 * MIN;
    const idle = await h.store.sweepAudit.recordSweep({
      clinicId: CLINIC_A,
      sessionId: SESSION,
      reason: 'sweeper_idle',
      objects: 1,
    });
    expect(idle).toBe(true);
    expect(h.store.audit.at(-1)).toMatchObject({ actorUserId: null, metadata: { by: 'sweeper' } });
  });
});
