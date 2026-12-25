import { createClinicDbRouter, createDb } from '@clinic-os/db';
import {
  buildWorld,
  CONTROL_APP_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import {
  createDockRouter,
  createStaticEntitlements,
  type DockEnv,
} from '@clinic-os/dock-sdk/server';
import { createPostgresStorage, decryptObject, deriveStorageKey } from '@clinic-os/station/storage';
import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAmbientScribeApi, defaultDeps } from '../api';
import { realPiece } from './helpers';

/*
 * T-112: recording with the files in Postgres, wired the way the Worker does it: every request has
 * its own router with ONE connection per patient DB, and the storage adapter uses that same one.
 * A storage call inside a session transaction waits for itself, so on the old code these hang.
 */

const s = openStack();
const seen: number[][] = [];
let w: World;
let ctx: { userId: string; clinicId: string };
let enc: string;

const HANG_MS = 15_000;

/** One Worker request. Fails when it hangs, and always closes its connections. */
async function send(path: string, init: RequestInit): Promise<Response> {
  const control = createDb(CONTROL_APP_URL, { max: 1 });
  const router = createClinicDbRouter({
    control: control.db,
    defaultPatientDatabaseUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    maxPools: 2,
    poolSize: 1,
  });
  const storage = createPostgresStorage({
    clinicId: ctx.clinicId,
    run: (fn) => router.withClinic(ctx, fn),
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
  });
  const api = createAmbientScribeApi({
    ...defaultDeps,
    storage: () => storage,
    scribeLive: () => Promise.resolve(true),
    extractor: (c, repo) => {
      const inner = defaultDeps.extractor(c, repo);
      return {
        id: 'spy',
        extract: (input) => {
          seen.push(input.chunks.map((k) => k.seq));
          return inner.extract(input);
        },
      };
    },
  });
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('clinic', ctx);
    c.set('role', 'doctor');
    c.set('clinicDb', router);
    await next();
  });
  app.route('/', createDockRouter(api, createStaticEntitlements({ enabled: ['ambient-scribe'] })));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      app.request(path, init),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('the request hangs')), HANG_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    await Promise.all([router.close(), control.sql.end({ timeout: 1 })]);
  }
}

const chunk = (sid: string, seq: number) =>
  send(`/encounters/${enc}/chunks`, {
    method: 'POST',
    headers: {
      'content-type': 'audio/webm',
      'x-scribe-session': sid,
      'x-scribe-seq': String(seq),
    },
    body: realPiece(seq),
  });
const finish = (sid: string, seqs: number[]) =>
  send(`/encounters/${enc}/finish`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: sid, seqs }),
  });
const keepalive = (sid: string) =>
  send(`/encounters/${enc}/sessions/${sid}/keepalive`, { method: 'POST' });
const discard = (sid: string) => send(`/encounters/${enc}/sessions/${sid}`, { method: 'DELETE' });

const files = async (sid: string): Promise<string[]> => {
  const rows = await s.patient`
    SELECT split_part(key, '/', 4) AS name FROM storage_transient
     WHERE clinic_id = ${ctx.clinicId} AND split_part(key, '/', 3) = ${sid} ORDER BY key`;
  return rows.map((r) => (r.name as string).replace(/\d{13}/, '<ms>'));
};
const session = async (sid: string) =>
  (
    await s.patient`
      SELECT finished_at IS NOT NULL AS finished, discarded_at IS NOT NULL AS discarded,
             wipe_reason, chunk_count
        FROM dk_ambient_scribe_sessions WHERE id = ${sid}`
  )[0];
const consent = (granted: boolean) =>
  s.patient`INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by)
            VALUES (${w.a.clinicId}, ${w.a.patientId}, 'ambient_recording', ${granted}, ${CONSENT_NOTICE_VERSION}, 'en', ${w.a.ownerId})`;

beforeAll(async () => {
  w = await buildWorld(s);
  ctx = { userId: w.a.doctorId, clinicId: w.a.clinicId };
  enc = w.a.encounterId;
  await consent(true);
});
beforeEach(() => {
  seen.length = 0;
});
afterEach(async () => {
  await s.patient`DELETE FROM storage_transient WHERE clinic_id = ${ctx.clinicId}`;
});
afterAll(() => s.end());

describe('recording with files in Postgres and one connection', () => {
  it('upload: stores the chunks in one bundle', async () => {
    const sid = randomUUID();
    expect((await chunk(sid, 0)).status).toBe(201);
    expect((await chunk(sid, 1)).status).toBe(201);
    expect(await files(sid)).toEqual(['a-<ms>.bin']);
    expect(await session(sid)).toMatchObject({ chunk_count: 2, finished: false });
  });

  it('Finish: extracts every chunk, then wipes and audits', async () => {
    const sid = randomUUID();
    await chunk(sid, 0);
    await chunk(sid, 1);
    const res = await finish(sid, [0, 1]);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ wiped: true });
    expect(seen).toEqual([[0, 1]]);
    expect(await files(sid)).toEqual([]);
    expect(await session(sid)).toMatchObject({ finished: true, wipe_reason: 'extracted' });
  });

  it('T-136: what a disk keeps of a deleted recording does not open with the key on the server', async () => {
    const sid = randomUUID();
    await chunk(sid, 0);
    // The bytes that Postgres also writes to its log and table file, where a DELETE leaves them.
    const [left] = await s.patient<{ key: string; content_type: string; ciphertext: Buffer }[]>`
      SELECT key, content_type, ciphertext FROM storage_transient WHERE split_part(key, '/', 3) = ${sid}`;
    expect((await discard(sid)).status).toBe(200);
    if (!left) throw new Error('nothing was stored');
    const { key, content_type, ciphertext } = left;
    const serverKey = await deriveStorageKey(DEV_CLINIC_DB_ENCRYPTION_KEY);
    const inner = await decryptObject(serverKey, key, content_type, new Uint8Array(ciphertext));
    // It opens the outer lock only. Inside is no bundle ("CSB1") and no WebM sound.
    expect(Buffer.from(inner).includes('CSB1')).toBe(false);
    expect(Buffer.from(inner).includes(Buffer.from(realPiece(0)).subarray(0, 16))).toBe(false);
    await expect(decryptObject(serverKey, key, content_type, inner)).rejects.toThrow(
      'failed authentication',
    );
  });

  it('keepalive: leaves one alive marker', async () => {
    const sid = randomUUID();
    await chunk(sid, 0);
    expect((await keepalive(sid)).status).toBe(200);
    expect((await keepalive(sid)).status).toBe(200);
    expect(await files(sid)).toEqual(['a-<ms>.bin', 'm-alive-<ms>']);
  });

  it('Discard: wipes at once', async () => {
    const sid = randomUUID();
    await chunk(sid, 0);
    const res = await discard(sid);
    expect(await res.json()).toEqual({ wiped: true });
    expect(await files(sid)).toEqual([]);
    expect(await session(sid)).toMatchObject({ discarded: true, wipe_reason: 'discarded' });
  });

  it('a refusal wipes what the session held', async () => {
    const sid = randomUUID();
    await chunk(sid, 0);
    await consent(false);
    try {
      const res = await chunk(sid, 1);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'consent_required', wiped: true });
    } finally {
      await consent(true);
    }
    expect(await files(sid)).toEqual([]);
    expect(await session(sid)).toMatchObject({ discarded: true, wipe_reason: 'consent_withdrawn' });
  });

  it('two uploads for one session at the same moment lose nothing', async () => {
    const sid = randomUUID();
    for (const pair of [
      [0, 1], // also the race to create the session
      [2, 3],
      [4, 5],
    ] as const) {
      const res = await Promise.all(pair.map((seq) => chunk(sid, seq)));
      expect(res.map((r) => r.status)).toEqual([201, 201]);
    }
    expect(await files(sid)).toEqual(['a-<ms>.bin']);
    expect((await finish(sid, [0, 1, 2, 3, 4, 5])).status).toBe(200);
    expect(seen).toEqual([[0, 1, 2, 3, 4, 5]]);
  });

  it('a session locked by something else ends as a retryable 504, and the retry works', async () => {
    const sid = randomUUID();
    await chunk(sid, 0);
    let release: () => void = () => undefined;
    const released = new Promise<void>((r) => (release = r));
    let locked: () => void = () => undefined;
    const isLocked = new Promise<void>((r) => (locked = r));
    const holder = s.patient.begin(async (tx) => {
      await tx`SELECT 1 FROM dk_ambient_scribe_sessions WHERE id = ${sid} FOR UPDATE`;
      locked();
      await released;
    });
    await isLocked;
    try {
      const calls = [chunk(sid, 1), finish(sid, [0]), keepalive(sid), discard(sid)];
      for (const res of await Promise.all(calls)) {
        expect(res.status).toBe(504);
        expect(res.headers.get('retry-after')).toBe('2');
        expect(await res.json()).toEqual({ error: 'busy' });
      }
    } finally {
      release();
      await holder;
    }
    expect((await chunk(sid, 1)).status).toBe(201);
    expect((await finish(sid, [0, 1])).status).toBe(200);
    expect(seen).toEqual([[0, 1]]);
  });
});
