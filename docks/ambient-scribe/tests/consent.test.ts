import { describe, expect, it } from 'vitest';
import { AUDIO_ROOT, parseAudioKey } from '../api/keys';
import {
  CLINIC_A,
  ENC_A,
  ENC_B,
  SESSION,
  USER_A,
  discard,
  finish,
  harness,
  putChunk,
  type Harness,
} from './helpers';

/** T-065: the server, not the screen, decides whether a visit may be recorded. */

const keepalive = (h: Harness, enc = ENC_A, session = SESSION) =>
  h.app.request(`/api/d/ambient-scribe/encounters/${enc}/sessions/${session}/keepalive`, {
    method: 'POST',
  });
const audio = (h: Harness) => h.storage.list(AUDIO_ROOT);
const wipeAudit = (reason: string, objects = 1) => ({
  clinicId: CLINIC_A,
  actorUserId: USER_A,
  action: 'scribe.audio_wiped',
  entityId: SESSION,
  metadata: { reason, objects, by: 'request' },
});

describe('voice gate: before a recording', () => {
  it('allows an owner and a doctor when consent is granted and the scribe is on', async () => {
    for (const role of ['owner', 'doctor'] as const) {
      const h = harness().role(role);
      expect((await putChunk(h, 0)).status).toBe(201);
      expect((await keepalive(h)).status).toBe(200);
      expect((await finish(h, [0])).status).toBe(200);
    }
  });

  it('refuses when consent was never recorded, and when the latest decision is no', async () => {
    for (const setUp of [
      (h: Harness) => void h.store.consents.clear(),
      (h: Harness) => h.consent(false),
    ]) {
      const h = harness();
      setUp(h);
      for (const res of [await putChunk(h, 0), await finish(h, [0]), await keepalive(h)]) {
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: 'consent_required' });
      }
      expect(await audio(h)).toEqual([]);
      expect(h.store.sessions.size).toBe(0);
      expect(h.store.audit).toEqual([]);
    }
  });

  it("refuses every other role, and leaves a doctor's open recording alone", async () => {
    const h = harness();
    await putChunk(h, 0);
    const before = await audio(h);
    for (const role of ['receptionist', 'nurse'] as const) {
      const other = h.role(role);
      for (const res of [
        await putChunk(other, 1),
        await finish(other, [0]),
        await keepalive(other),
      ]) {
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: 'role_not_allowed' });
      }
    }
    expect(await audio(h)).toEqual(before);
  });

  it('refuses while the scribe gate is off', async () => {
    const h = harness();
    h.gate.live = false;
    const res = await putChunk(h, 0);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'scribe_not_live' });
    expect(await audio(h)).toEqual([]);
    expect(h.store.sessions.size).toBe(0);
  });

  it("refuses another clinic's encounter on every voice route", async () => {
    const h = harness();
    for (const res of [
      await putChunk(h, 0, { enc: ENC_B }),
      await finish(h, [0], { enc: ENC_B }),
      await keepalive(h, ENC_B),
    ]) {
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'encounter_not_found' });
    }
    expect(await audio(h)).toEqual([]);
  });

  it("fails closed with a retryable 503 when the gate can't be read, and wipes nothing", async () => {
    const h = harness();
    await putChunk(h, 0);
    const before = await audio(h);
    h.gate.live = 'down';
    for (const res of [await putChunk(h, 1), await finish(h, [0])]) {
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'gate_unavailable' });
    }
    expect(await audio(h)).toEqual(before);
    h.gate.live = true;
    expect((await putChunk(h, 1)).status).toBe(201);
  });
});

describe('voice gate: during a recording', () => {
  it.each([
    ['the next chunk', (h: Harness) => putChunk(h, 1)],
    ['Finish', (h: Harness) => finish(h, [0])],
    ['a keepalive while paused', (h: Harness) => keepalive(h)],
  ])('a withdrawal is seen by %s: refused, wiped and audited', async (_name, call) => {
    let extracted = 0;
    const h = harness({
      extractor: { id: 'spy', extract: () => Promise.reject(new Error(String(++extracted))) },
    });
    await putChunk(h, 0);
    h.consent(false);
    const res = await call(h);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'consent_required', wiped: true });
    expect(await audio(h)).toEqual([]);
    expect(extracted).toBe(0);
    expect(h.store.sessions.get(SESSION)?.wipeReason).toBe('consent_withdrawn');
    expect(h.store.audit).toEqual([wipeAudit('consent_withdrawn')]);

    // Agreeing again needs a new recording: the old session stays closed, and is audited once.
    h.consent(true);
    expect((await putChunk(h, 2)).status).toBe(409);
    expect(h.store.audit).toHaveLength(1);
  });

  it('switching the scribe off mid-session also wipes what is held', async () => {
    const h = harness();
    await putChunk(h, 0);
    h.gate.live = false;
    const res = await putChunk(h, 1);
    expect(await res.json()).toEqual({ error: 'scribe_not_live', wiped: true });
    expect(await audio(h)).toEqual([]);
    expect(h.store.audit).toEqual([wipeAudit('scribe_off')]);
  });

  it('catches a withdrawal that lands after the first check but before the audio is stored', async () => {
    const h = harness();
    await putChunk(h, 0);
    // Reading the bundle happens under the session lock, after the first consent check.
    const get = h.storage.get.bind(h.storage);
    h.storage.get = (key) => {
      h.consent(false);
      return get(key);
    };
    const res = await putChunk(h, 1);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'consent_required', wiped: true });
    expect(await audio(h)).toEqual([]);
  });

  it('never wipes a session of a different encounter', async () => {
    const h = harness();
    const enc2 = '00000000-0000-4000-8000-0000000e0a02';
    h.store.encounters.add(`${CLINIC_A}/${enc2}`); // no consent for this patient
    await putChunk(h, 0);
    const res = await putChunk(h, 1, { enc: enc2 });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'consent_required' });
    expect(await audio(h)).toHaveLength(1);
  });

  it('leaves the marker for the sweeper when the wipe itself fails', async () => {
    const h = harness();
    await putChunk(h, 0);
    h.consent(false);
    h.storage.delete = () => Promise.reject(new Error('gcs 503'));
    const res = await putChunk(h, 1);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'consent_required', wiped: false });
    const kinds = (await audio(h)).map((k) => parseAudioKey(k)?.kind).sort();
    expect(kinds).toEqual(['bundle', 'finished']);
  });

  it('Discard still works for anyone in the clinic after consent is withdrawn', async () => {
    const h = harness();
    await putChunk(h, 0);
    h.consent(false);
    expect((await discard(h.role('nurse'))).status).toBe(200);
    expect(await audio(h)).toEqual([]);
  });
});
