import { createGcsStorage, createMemoryStorage } from '@clinic-os/station/storage';
import { describe, expect, it } from 'vitest';
import { createFakeGcs } from '../../../packages/station/src/storage/fake-gcs';
import { createRecordingKeys, runSweep } from '../api';
import { bundleKey, finishedMarkerKey, AUDIO_ROOT } from '../api/keys';
import { lockBundle, MAX_KEY_AGE_MS, openBundle } from '../api/recording-keys';
import {
  chunk,
  CLINIC_A,
  CLINIC_B,
  discard,
  ENC_A,
  finish,
  harness,
  putChunk,
  SESSION,
  type Harness,
} from './helpers';

/* T-136: what is left of a deleted recording can't be opened, and a restart has one clear result. */

const MIN = 60_000;
const keepalive = (h: Harness) =>
  h.app.request(`/api/d/ambient-scribe/encounters/${ENC_A}/sessions/${SESSION}/keepalive`, {
    method: 'POST',
  });
const audio = (h: Harness) => h.storage.list(AUDIO_ROOT);
const row = (h: Harness) => h.store.sessions.get(SESSION);
const text = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes);

describe('recording keys', () => {
  it('gives each recording its own key, which no code can read out', async () => {
    const keys = createRecordingKeys();
    const [a, again, b] = await Promise.all([
      keys.forUpload(CLINIC_A, SESSION),
      keys.forUpload(CLINIC_A, SESSION),
      keys.forUpload(CLINIC_B, SESSION),
    ]);
    if (!a || !b) throw new Error('no key');
    expect(again).toBe(a);
    await expect(crypto.subtle.exportKey('raw', a.aes)).rejects.toThrow();
    const stored = await lockBundle(a, 'k', chunk(0));
    expect(await openBundle(a, 'k', stored)).toEqual(chunk(0));
    await expect(openBundle(b, 'k', stored)).rejects.toThrow('failed authentication');
  });

  it('a destroyed key never comes back, and an old one is forgotten', async () => {
    let t = 0;
    const keys = createRecordingKeys(() => t);
    await keys.forUpload(CLINIC_A, SESSION);
    keys.destroy(CLINIC_A, SESSION);
    expect(await keys.get(CLINIC_A, SESSION)).toBeNull();
    expect(await keys.forUpload(CLINIC_A, SESSION)).toBeNull();
    expect(keys.knows(CLINIC_A, SESSION)).toBe(true);

    await keys.forUpload(CLINIC_B, SESSION);
    t = MAX_KEY_AGE_MS;
    keys.expire();
    expect(keys.knows(CLINIC_B, SESSION)).toBe(true);
    t += 1;
    keys.expire();
    expect(keys.knows(CLINIC_B, SESSION)).toBe(false);
  });

  it('only locked sound reaches storage', async () => {
    const h = harness();
    await putChunk(h, 0);
    const key = row(h)?.objectKey ?? '';
    const stored = (await h.storage.get(key))?.body ?? new Uint8Array();
    expect(stored.byteLength).toBeGreaterThan(200);
    expect(text(stored)).not.toContain('SYNTHAUDIO');
    expect((await h.frames(key))[0]?.bytes).toEqual(chunk(0));
  });

  it('the files bucket gets it locked too, and Finish still reads it', async () => {
    const gcs = createFakeGcs('b');
    const h = harness({
      storage: createGcsStorage({
        bucket: 'b',
        fetch: gcs.fetch,
        tokens: { getToken: () => Promise.resolve('test-token') },
      }),
    });
    await putChunk(h, 0);
    await putChunk(h, 1);
    const sent = [...gcs.objects.values()].map((o) => text(o.body));
    expect(sent).toHaveLength(1);
    expect(sent.join()).not.toContain('SYNTHAUDIO');
    expect((await finish(h, [0, 1])).status).toBe(200);
    expect(gcs.objects.size).toBe(0);
  });

  it.each([
    ['Finish', (h: Harness) => finish(h, [0])],
    ['Discard', (h: Harness) => discard(h)],
    ['a withdrawn consent', (h: Harness) => (h.consent(false), putChunk(h, 1))],
  ])('%s destroys the key, even when storage refuses to delete', async (_, end) => {
    const h = harness();
    await putChunk(h, 0);
    const key = row(h)?.objectKey ?? '';
    h.storage.delete = () => Promise.reject(new Error('gcs 503'));
    await end(h);
    expect(await audio(h)).toContain(key);
    await expect(h.frames(key)).rejects.toThrow('no key');
  });

  it('the sweeper destroys the key of a recording it deletes, and of no other', async () => {
    const keys = createRecordingKeys();
    const storage = createMemoryStorage();
    const other = SESSION.replace(/1$/, '2');
    const t = Date.UTC(2026, 11, 21);
    for (const id of [SESSION, other]) {
      await keys.forUpload(CLINIC_A, id);
      await storage.put(bundleKey(CLINIC_A, id, t), 'x');
    }
    await storage.put(finishedMarkerKey(CLINIC_A, SESSION, t), '');
    storage.delete = () => Promise.reject(new Error('gcs 503'));
    const audit = { recordSweep: () => Promise.resolve(true) };
    await expect(runSweep({ storage, audit, keys, now: () => t + 3 * MIN })).rejects.toThrow();
    expect(await keys.get(CLINIC_A, SESSION)).toBeNull();
    expect(await keys.get(CLINIC_A, other)).not.toBeNull();
  });
});

describe('the API restarts during a visit', () => {
  it.each([
    ['the next piece', (h: Harness) => putChunk(h, 1)],
    ['the next keepalive', keepalive],
    ['Finish', (h: Harness) => finish(h, [0])],
  ])('%s says that the recording is gone, and wipes it', async (_, next) => {
    const h = harness();
    await putChunk(h, 0);
    h.restart();
    const res = await next(h);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'session_closed', wiped: true });
    expect(await audio(h)).toEqual([]);
    expect(row(h)).toMatchObject({ wipeReason: 'orphan', extraction: null });
    expect(h.store.audit).toHaveLength(1);
    // Asking again gets the same answer, and a piece can't start it anew.
    for (const again of [await finish(h, [0]), await putChunk(h, 1), await keepalive(h)]) {
      expect(again.status).toBe(409);
      expect(await again.json()).toEqual({ error: 'session_closed' });
    }
    expect(await audio(h)).toEqual([]);
  });

  it('a recording without any stored sound goes on', async () => {
    const h = harness();
    h.restart();
    expect((await putChunk(h, 0)).status).toBe(201);
    expect((await finish(h, [0])).status).toBe(200);
  });

  it('a new recording for the same visit works', async () => {
    const h = harness();
    await putChunk(h, 0);
    h.restart();
    await putChunk(h, 1);
    const session = SESSION.replace(/1$/, '2');
    expect((await putChunk(h, 0, { session })).status).toBe(201);
    expect((await finish(h, [0], { session })).status).toBe(200);
  });

  it('while the model was reading: failed at once, not after minutes of waiting', async () => {
    const h = harness();
    await putChunk(h, 0);
    const s = row(h);
    if (!s) throw new Error('no session');
    Object.assign(s, { finishedAt: new Date(h.clock.t), extraction: 'running' });
    expect((await finish(h, [0])).status).toBe(504); // the same process is still reading
    h.restart();
    const res = await finish(h, [0]);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'extraction_failed', wiped: true });
    expect(await audio(h)).toEqual([]);
    expect(row(h)).toMatchObject({ extraction: 'failed', wipeReason: 'extraction_failed' });
  });

  it('after the draft was saved but before the wipe: the doctor gets the draft', async () => {
    const h = harness();
    await putChunk(h, 0);
    const s = row(h);
    if (!s) throw new Error('no session');
    Object.assign(s, { finishedAt: new Date(h.clock.t), extraction: 'running' });
    const draft = { rx: {} } as never;
    h.store.prescriptions.set(`${CLINIC_A}/${ENC_A}`, draft);
    h.store.savedAt.set(`${CLINIC_A}/${ENC_A}`, h.clock.t);
    h.restart();
    const res = await finish(h, [0]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ draft: { rx: {} }, wiped: true });
    expect(row(h)).toMatchObject({ extraction: 'done', wipeReason: 'extracted' });
    expect(await audio(h)).toEqual([]);
  });
});
