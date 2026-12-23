import type { RxDraft } from '@clinic-os/schemas';
import { describe, expect, it } from 'vitest';
import { decodeBundle } from '../api/bundle';
import { ExtractionUnavailableError, type ScribeExtractor } from '../api/extraction';
import { AUDIO_ROOT, parseAudioKey } from '../api/keys';
import { MAX_CHUNK_BYTES, runSweep } from '../api';
import {
  CLINIC_A,
  ENC_A,
  ENC_B,
  SESSION,
  USER_A,
  chunk,
  discard,
  finish,
  harness,
  putChunk,
} from './helpers';

describe('ambient-scribe api: gate', () => {
  it('is blocked (403) for a clinic without the dock', async () => {
    const res = await putChunk(harness({ enabled: [] }), 0);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'dock_not_enabled', dock: 'ambient-scribe' });
  });

  it('is 401 without a signed-in clinic', async () => {
    expect((await putChunk(harness().as(null), 0)).status).toBe(401);
  });

  it('answers when the dock is enabled', async () => {
    const res = await harness().app.request('/api/d/ambient-scribe');
    expect(await res.json()).toEqual({ dock: 'ambient-scribe', ok: true });
  });
});

describe('ambient-scribe api: chunks', () => {
  it('stores chunks in one bundle per session under an opaque key', async () => {
    const h = harness();
    expect((await putChunk(h, 0)).status).toBe(201);
    h.clock.t += 10_000;
    expect((await putChunk(h, 2)).status).toBe(201);
    const keys = await h.storage.list(AUDIO_ROOT);
    expect(keys).toHaveLength(1);
    const key = keys[0] ?? '';
    expect(key).toMatch(new RegExp(`^scribe-audio/${CLINIC_A}/${SESSION}/a-\\d{13}\\.bin$`));
    expect(parseAudioKey(key)).toMatchObject({ kind: 'bundle', atMs: h.clock.t });
    const frames = decodeBundle((await h.storage.get(key))?.body ?? new Uint8Array());
    expect(frames.map((f) => f.seq)).toEqual([0, 2]);
    expect(frames[1]?.bytes).toEqual(chunk(2));
    const s = h.store.sessions.get(SESSION);
    expect(s).toMatchObject({ clinicId: CLINIC_A, encounterId: ENC_A, chunkCount: 2 });
  });

  it('is idempotent per (session, seq): a retried chunk replaces itself', async () => {
    const h = harness();
    await putChunk(h, 0);
    await putChunk(h, 1);
    expect((await putChunk(h, 1)).status).toBe(201);
    const [key] = await h.storage.list(AUDIO_ROOT);
    const frames = decodeBundle((await h.storage.get(key ?? ''))?.body ?? new Uint8Array());
    expect(frames.map((f) => f.seq)).toEqual([0, 1]);
    expect(h.store.sessions.get(SESSION)?.chunkCount).toBe(2);
  });

  it('serialises concurrent uploads to one session (no lost chunk)', async () => {
    const h = harness();
    const res = await Promise.all([0, 1, 2, 3, 4].map((seq) => putChunk(h, seq)));
    expect(res.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    const keys = await h.storage.list(AUDIO_ROOT);
    expect(keys).toHaveLength(1);
    const frames = decodeBundle((await h.storage.get(keys[0] ?? ''))?.body ?? new Uint8Array());
    expect(frames.map((f) => f.seq)).toEqual([0, 1, 2, 3, 4]);
  });

  it('rejects bad input with codes only', async () => {
    const h = harness();
    expect((await putChunk(h, 0, { type: 'text/plain' })).status).toBe(415);
    expect((await putChunk(h, 0, { session: 'not-a-uuid' })).status).toBe(400);
    expect((await putChunk(h, 10_000)).status).toBe(400);
    expect((await putChunk(h, 0, { body: new Uint8Array(0) })).status).toBe(400);
    const big = await putChunk(h, 0, { body: new Uint8Array(MAX_CHUNK_BYTES + 1) });
    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({ error: 'chunk_too_large' });
  });

  it('refuses an encounter of another clinic, and never shows another clinic its session', async () => {
    const h = harness();
    const foreign = await putChunk(h, 0, { enc: ENC_B });
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toEqual({ error: 'encounter_not_found' });
    const missing = await putChunk(h, 0, { enc: '00000000-0000-4000-8000-0000000e0fff' });
    expect(missing.status).toBe(403); // same answer: nothing learned about other clinics
    expect(await missing.json()).toEqual({ error: 'encounter_not_found' });
    expect(await h.storage.list(AUDIO_ROOT)).toEqual([]);
    await putChunk(h, 0);
    const b = h.as('b');
    const res = await putChunk(b, 1, { enc: ENC_B });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'session_not_found' });
    expect((await finish(b, [0], { enc: ENC_B })).status).toBe(404);
  });

  it('refuses audio for a session on a different encounter', async () => {
    const h = harness();
    const enc2 = '00000000-0000-4000-8000-0000000e0a02';
    h.store.encounters.add(`${CLINIC_A}/${enc2}`);
    h.consent(true, enc2);
    await putChunk(h, 0);
    expect((await putChunk(h, 1, { enc: enc2 })).status).toBe(404);
  });

  it('stops accepting audio after an hour', async () => {
    const h = harness();
    await putChunk(h, 0);
    h.clock.t += 61 * 60_000;
    expect((await putChunk(h, 1)).status).toBe(409);
  });

  it('503s (and stores nothing) when storage is not configured', async () => {
    const h = harness({ storage: null });
    const res = await putChunk(h, 0);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'storage_unavailable' });
  });
});

describe('ambient-scribe api: finish and the immediate wipe', () => {
  it('returns the draft and deletes every audio object, with an audit row', async () => {
    const h = harness();
    await putChunk(h, 0);
    await putChunk(h, 1);
    const res = await finish(h, [0, 1]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { draft: RxDraft; wiped: boolean };
    expect(body.wiped).toBe(true);
    expect(body.draft.medications[0]?.brand).toBe('Dolo 650');
    expect(await h.storage.list(AUDIO_ROOT)).toEqual([]);
    expect(h.store.sessions.get(SESSION)).toMatchObject({
      wipeReason: 'extracted',
      extraction: 'done',
    });
    expect(h.store.audit).toEqual([
      {
        clinicId: CLINIC_A,
        actorUserId: USER_A,
        action: 'scribe.audio_wiped',
        entityId: SESSION,
        metadata: { reason: 'extracted', objects: 1, by: 'request' },
      },
    ]);
  });

  it('passes the chunks to the extractor in seq order', async () => {
    const seen: number[][] = [];
    const extractor: ScribeExtractor = {
      id: 'spy',
      extract: (input) => {
        seen.push(input.chunks.map((c) => c.seq));
        expect(input.chunks.every((c) => c.mimeType === 'audio/webm')).toBe(true);
        return Promise.resolve({
          chief_complaints: [],
          diagnosis: [],
          investigations: [],
          advice: [],
          prior_meds_mentioned_not_prescribed: [],
          follow_up: null,
          audio_quality: 'ok',
          medications: [],
        });
      },
    };
    const h = harness({ extractor });
    await putChunk(h, 3);
    await putChunk(h, 0);
    expect((await finish(h, [0, 3])).status).toBe(200);
    expect(seen).toEqual([[0, 3]]);
  });

  it('409s with the missing seqs so the browser can re-upload them', async () => {
    const h = harness();
    await putChunk(h, 0);
    const res = await finish(h, [0, 1, 2]);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'missing_chunks', missing: [1, 2] });
    expect((await h.storage.list(AUDIO_ROOT)).length).toBe(1); // still open, nothing finished
  });

  it('wipes even when extraction fails, and says so with a code only', async () => {
    const h = harness({
      extractor: {
        id: 'boom',
        extract: () => Promise.reject(new Error('SYNTHAUDIO transcript leaked')),
      },
    });
    await putChunk(h, 0);
    const res = await finish(h, [0]);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'extraction_failed', wiped: true });
    expect(await h.storage.list(AUDIO_ROOT)).toEqual([]);
    expect(h.store.sessions.get(SESSION)?.wipeReason).toBe('extraction_failed');
  });

  it('the T-021 stub refuses under vertex_mumbai (503) and the audio is still wiped', async () => {
    const { createStubExtractor } = await import('../api/extraction');
    const h = harness({ extractor: createStubExtractor({ AI_MODE: 'vertex_mumbai' }) });
    await putChunk(h, 0);
    const res = await finish(h, [0]);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'extraction_unavailable', wiped: true });
    expect(await h.storage.list(AUDIO_ROOT)).toEqual([]);
    expect(new ExtractionUnavailableError('x').name).toBe('ExtractionUnavailableError');
  });

  it('closes the session: later chunks and a second Finish are refused', async () => {
    const h = harness();
    await putChunk(h, 0);
    await finish(h, [0]);
    expect((await putChunk(h, 1)).status).toBe(409);
    expect((await finish(h, [0])).status).toBe(409);
    expect(await h.storage.list(AUDIO_ROOT)).toEqual([]);
  });

  it('leaves the Finish marker for the sweeper when the immediate delete fails', async () => {
    const h = harness();
    await putChunk(h, 0);
    const realDelete = h.storage.delete.bind(h.storage);
    h.storage.delete = () => Promise.reject(new Error('gcs 503'));
    const res = await finish(h, [0]);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { wiped: boolean }).wiped).toBe(false);
    const kinds = (await h.storage.list(AUDIO_ROOT)).map((k) => parseAudioKey(k)?.kind).sort();
    expect(kinds).toEqual(['bundle', 'finished']);
    h.storage.delete = realDelete;
  });
});

describe('ambient-scribe api: discard', () => {
  it('wipes at once and audits it', async () => {
    const h = harness();
    await putChunk(h, 0);
    const res = await discard(h);
    expect(await res.json()).toEqual({ wiped: true });
    expect(await h.storage.list(AUDIO_ROOT)).toEqual([]);
    expect(h.store.sessions.get(SESSION)).toMatchObject({ wipeReason: 'discarded' });
    expect(h.store.sessions.get(SESSION)?.discardedAt).not.toBeNull();
    expect(h.store.audit.map((a) => a.metadata.reason)).toEqual(['discarded']);
    expect((await putChunk(h, 1)).status).toBe(409);
  });

  it('is a no-op for a session that never uploaded', async () => {
    const res = await discard(harness());
    expect(await res.json()).toEqual({ wiped: true, objects: 0 });
  });
});

describe('ambient-scribe api: keepalive and the no-Finish retention', () => {
  const keepalive = (h: ReturnType<typeof harness>, session = SESSION, enc = ENC_A) =>
    h.app.request(`/api/d/ambient-scribe/encounters/${enc}/sessions/${session}/keepalive`, {
      method: 'POST',
    });
  const MIN = 60_000;

  it('keeps one alive marker per open session and refreshes the row', async () => {
    const h = harness();
    expect((await keepalive(h)).status).toBe(404); // nothing uploaded yet: no session
    await putChunk(h, 0);
    h.clock.t += MIN;
    expect((await keepalive(h)).status).toBe(200);
    h.clock.t += MIN;
    expect((await keepalive(h)).status).toBe(200);
    const kinds = (await h.storage.list(AUDIO_ROOT)).map((k) => parseAudioKey(k)?.kind).sort();
    expect(kinds).toEqual(['alive', 'bundle']);
    expect(h.store.sessions.get(SESSION)?.lastSeenAt.getTime()).toBe(h.clock.t);
  });

  it('another clinic can not keep a session alive', async () => {
    const h = harness();
    await putChunk(h, 0);
    expect((await keepalive(h.as('b'), SESSION, ENC_B)).status).toBe(404);
  });

  it('a paused session with keepalives survives; once the browser goes quiet the audio is gone ≤ 5 min after the last contact', async () => {
    const h = harness();
    await putChunk(h, 0);
    // Paused for 10 minutes: the browser pings every minute and the sweeper runs every minute.
    for (let m = 1; m <= 10; m += 1) {
      h.clock.t += MIN;
      expect((await keepalive(h)).status).toBe(200);
      await runSweep({ storage: h.storage, audit: h.store.sweepAudit, now: () => h.clock.t });
    }
    expect(
      (await h.storage.list(AUDIO_ROOT)).some((k) => parseAudioKey(k)?.kind === 'bundle'),
    ).toBe(true);
    // Tab closed: no Finish, no keepalive.
    const lastContact = h.clock.t;
    let goneAfter: number | null = null;
    for (let m = 1; m <= 6 && goneAfter === null; m += 1) {
      h.clock.t = lastContact + m * MIN;
      await runSweep({ storage: h.storage, audit: h.store.sweepAudit, now: () => h.clock.t });
      if ((await h.storage.list(AUDIO_ROOT)).length === 0) goneAfter = m;
    }
    expect(goneAfter).not.toBeNull();
    expect(goneAfter).toBeLessThanOrEqual(5);
    expect(h.store.audit.at(-1)).toMatchObject({
      metadata: { reason: 'sweeper_idle', by: 'sweeper' },
    });
    // The browser comes back: the session is closed, so it falls back instead of re-recording.
    h.clock.t = lastContact + 6 * MIN;
    expect((await keepalive(h)).status).toBe(409);
    expect((await putChunk(h, 1)).status).toBe(409);
  });

  it('a chunk is refused when the bundle was wiped but the audit is still pending', async () => {
    const h = harness();
    await putChunk(h, 0);
    for (const k of await h.storage.list(AUDIO_ROOT)) await h.storage.delete(k);
    const r = await putChunk(h, 1);
    expect(r.status).toBe(409);
    expect(await h.storage.list(AUDIO_ROOT)).toEqual([]);
  });

  it('keepalives stop extending a session after 90 minutes', async () => {
    const h = harness();
    await putChunk(h, 0);
    h.clock.t += 91 * MIN;
    expect((await keepalive(h)).status).toBe(409);
  });
});
