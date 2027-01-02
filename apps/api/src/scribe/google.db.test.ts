import { createDb, withClinic, withUser } from '@clinic-os/db/client';
import {
  asRole,
  attempt,
  buildWorld,
  CONTROL_APP_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  makeClinic,
  openStack,
  PATIENT_APP_URL,
  refreshMirror,
  type ClinicWorld,
  type World,
} from '@clinic-os/db/testing';
import { CONSENT_NOTICE_VERSION, type Role } from '@clinic-os/schemas';
import { COMMON_BRANDS } from '@clinic-os/scribe';
import { getScribeMode, recordScribeEvalRun } from '@clinic-os/scribe/db';
import { GOOGLE_REFUSALS, type GoogleRefusal } from '@clinic-os/scribe/google';
import {
  AUDIO_EXTRACT_PROMPT,
  MOCK_DRAFT,
  SCRIBE_SYSTEM_PROMPT,
  spellingLine,
  type FetchLike,
} from '@clinic-os/station/ai';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../index';
import { googleCostPaise } from './google';

/*
 * T-095: paid Google for one or two consenting clinics, through the real API and the real
 * databases. Google is a stand-in that keeps what it is sent. Made-up people and sound only.
 */

const MODEL = 'gemini-3.5-flash';
const PROJECT = 'soma-made-up-test';
const MODEL_URL = `https://aiplatform.googleapis.com/v1/projects/${PROJECT}/locations/global/publishers/google/models/${MODEL}:generateContent`;
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const ENV = {
  APP_ENV: 'test',
  AI_MODE: 'mock',
  GOOGLE_SCRIBE_PROJECT_ID: PROJECT,
  GOOGLE_SCRIBE_MODEL_ID: MODEL,
  GOOGLE_SCRIBE_SA_KEY_JSON: JSON.stringify({
    type: 'service_account',
    client_email: 'made-up@example.test',
    private_key: privateKey,
  }),
};

const sent: { url: string; init: RequestInit | undefined }[] = [];
/** What the stand-in for Google does with a recording. */
let google: 'answers' | 'down' = 'answers';
const fakeGoogle: FetchLike = (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  sent.push({ url, init });
  if (url === TOKEN_URL) {
    return Promise.resolve(Response.json({ access_token: 'made-up-token', expires_in: 3600 }));
  }
  if (google === 'down') return Promise.resolve(new Response('no', { status: 400 }));
  return Promise.resolve(
    Response.json({
      candidates: [
        { content: { parts: [{ text: JSON.stringify(MOCK_DRAFT) }] }, finishReason: 'STOP' },
      ],
      usageMetadata: { promptTokenCount: 5_000, candidatesTokenCount: 1_000 },
    }),
  );
};
const recordings = () => sent.filter((r) => r.url !== TOKEN_URL);

const s = openStack();
const control = createDb(CONTROL_APP_URL, { max: 4 });
const storage = createMemoryStorage();
let w: World;
let who: { userId: string; clinicId: string; role: Role };
/** Set only while a test acts as the Super Admin. */
let adminSession: unknown = null;
const app = createApp({
  storage,
  integrationFetch: fakeGoogle,
  databases: {
    controlUrl: CONTROL_APP_URL,
    defaultPatientUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
  },
  auth: async (c, next) => {
    c.set('clinic', { clinicId: who.clinicId, userId: who.userId });
    c.set('role', who.role);
    (c as unknown as { set: (k: string, v: unknown) => void }).set('session', adminSession);
    await next();
  },
});

const piece = (n: number) =>
  Uint8Array.from(
    readFileSync(
      new URL(`../../../../packages/scribe/test/fixtures/piece-${n}.webm`, import.meta.url),
    ),
  );
const base = (c: ClinicWorld) => `/api/d/ambient-scribe/encounters/${c.encounterId}`;
const chunk = (c: ClinicWorld, session: string, seq = 0, env: object = ENV) =>
  app.request(
    `${base(c)}/chunks`,
    {
      method: 'POST',
      headers: {
        'content-type': 'audio/webm',
        'x-scribe-session': session,
        'x-scribe-seq': String(seq),
      },
      body: piece(seq),
    },
    env,
  );
const finish = (c: ClinicWorld, session: string, seqs = [0], env: object = ENV) =>
  app.request(
    `${base(c)}/finish`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: session, seqs }),
    },
    env,
  );
const dictate = (c: ClinicWorld, env: object = ENV) =>
  app.request(
    `/api/d/quick-dictate/encounters/${c.encounterId}/dictate`,
    { method: 'POST', headers: { 'content-type': 'audio/webm' }, body: piece(0) },
    env,
  );
const errorOf = async (res: Response) => ((await res.json()) as { error?: string }).error;
const asDoctorOf = (c: ClinicWorld) => {
  who = { userId: c.doctorId, clinicId: c.clinicId, role: 'doctor' };
};

async function recordTest(
  c: ClinicWorld,
  over: {
    hallucinated?: number;
    fn?: number;
    model?: string;
    reading?: string;
    mode?: string;
  } = {},
) {
  const counts = {
    tp: 60,
    fp: 1,
    fn: over.fn ?? 1,
    predictedRows: 61,
    hallucinatedRows: over.hallucinated ?? 0,
  };
  await withUser(control.db, { userId: w.superAdminId }, (tx) =>
    recordScribeEvalRun(tx, {
      clinicId: c.clinicId,
      recordedBy: w.superAdminId,
      reportJson: JSON.stringify({
        adapter: 'pipeline:vertex',
        dataset: 'owner_clips',
        provider: 'vertex',
        aiMode: over.mode ?? 'vertex_global',
        modelId: over.model ?? MODEL,
        reading: over.reading ?? 'one_step',
        pipelineVersion: 'test',
        summary: { cases: 1, ...counts },
        gate: { pass: true, failures: [] },
        cases: [{ caseId: randomUUID(), ...counts }],
      }),
    }),
  );
}

const READY = {
  enabled: true,
  model_id: MODEL,
  monthly_limit_inr: 500,
  agreement_in_use: true,
  consent_in_use: true,
  memory_copy_off: true,
};
/** Straight into the table, as the Super Admin or as the database's owner. */
const setSwitch = (
  c: ClinicWorld,
  over: Partial<typeof READY> = {},
  by: 'admin' | 'owner' = 'admin',
) => {
  const v = { ...READY, ...over };
  const sqlText = `
    INSERT INTO clinic_google_scribe (clinic_id, enabled, model_id, monthly_limit_inr,
      agreement_in_use, consent_in_use, memory_copy_off, updated_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (clinic_id) DO UPDATE SET enabled = EXCLUDED.enabled, model_id = EXCLUDED.model_id,
      monthly_limit_inr = EXCLUDED.monthly_limit_inr, agreement_in_use = EXCLUDED.agreement_in_use,
      consent_in_use = EXCLUDED.consent_in_use, memory_copy_off = EXCLUDED.memory_copy_off,
      updated_by = EXCLUDED.updated_by`;
  const params = [
    c.clinicId,
    v.enabled,
    v.model_id,
    v.monthly_limit_inr,
    v.agreement_in_use,
    v.consent_in_use,
    v.memory_copy_off,
    w.superAdminId,
  ];
  return by === 'owner'
    ? s.control.begin((q) => attempt(q, sqlText, params))
    : asRole(s.controlApp, { userId: w.superAdminId }, (q) => attempt(q, sqlText, params));
};
/** Takes a condition away behind the switch's back, as time or another person could. */
const undo = (c: ClinicWorld, set: string) =>
  s.control.begin(async (q) => {
    await q.unsafe('ALTER TABLE clinic_google_scribe DISABLE TRIGGER clinic_google_scribe_check');
    await q.unsafe(`UPDATE clinic_google_scribe SET ${set} WHERE clinic_id = $1`, [c.clinicId]);
    await q.unsafe('ALTER TABLE clinic_google_scribe ENABLE TRIGGER clinic_google_scribe_check');
  });
const begin = (c: ClinicWorld, userId = c.doctorId, model = MODEL) =>
  asRole(s.controlApp, { userId, clinicId: c.clinicId }, async (q) => {
    const [row] = await q<{ a: { refusal?: string; call_id?: string } }[]>`
      SELECT app.google_scribe_begin(${model}, 60, 100) AS a`;
    return row?.a ?? {};
  });
const calls = (c: ClinicWorld) => s.control<
  { seconds: number; cost_paise: number; settled_at: Date | null }[]
>`SELECT seconds, cost_paise, settled_at FROM google_scribe_calls
   WHERE clinic_id = ${c.clinicId} ORDER BY started_at`;
const consent = (c: ClinicWorld, granted: boolean, version = CONSENT_NOTICE_VERSION) =>
  s.patient`INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language,
                                  recorded_by, recorded_at)
            VALUES (${c.clinicId}, ${c.patientId}, 'ambient_recording', ${granted}, ${version}, 'en',
                    ${c.ownerId}, clock_timestamp())`;

beforeAll(async () => {
  w = await buildWorld(s);
  await s.control`INSERT INTO system_settings (id) VALUES (1) ON CONFLICT DO NOTHING`;
  await s.control`UPDATE system_settings SET data_mode = 'synthetic' WHERE id = 1`;
  for (const c of [w.a, w.b]) {
    for (const dock of ['ambient-scribe', 'quick-dictate']) {
      await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
        VALUES (${c.clinicId}, ${dock}, true, 'override')
        ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
    }
    await refreshMirror(s, c.clinicId, c.target);
  }
});
beforeEach(async () => {
  await s.control`DELETE FROM google_scribe_calls`;
  await s.control`DELETE FROM clinic_google_scribe`;
  await recordTest(w.a);
  await consent(w.a, true);
  sent.length = 0;
  google = 'answers';
  asDoctorOf(w.a);
});
afterAll(async () => {
  await s.control`DELETE FROM google_scribe_calls`;
  await s.control`DELETE FROM clinic_google_scribe`;
  await Promise.all([s.end(), control.sql.end()]);
});

describe('one recording on paid Google', () => {
  it('sends the sound to one address, with nothing that says who or where', async () => {
    expect((await setSwitch(w.a)).ok).toBe(true);
    const session = randomUUID();
    expect((await chunk(w.a, session, 0)).status).toBe(201);
    expect((await chunk(w.a, session, 1)).status).toBe(201);
    const res = await finish(w.a, session, [0, 1]);
    expect(res.status).toBe(200);
    const { draft, wiped } = (await res.json()) as {
      wiped: boolean;
      draft: { provider: string; review: { flags: string[] }[] };
    };
    expect(draft.provider).toBe(`vertex:${MODEL}`);
    // Every line shows what was heard and waits for the doctor.
    expect(draft.review.length).toBeGreaterThan(0);
    for (const r of draft.review) expect(r.flags).toContain('QUOTE_UNCHECKED');

    // The sound is gone, and the database says when.
    expect(wiped).toBe(true);
    expect(await storage.list('')).toEqual([]);
    const [row] =
      await s.patient`SELECT wipe_reason, wiped_at - finished_at < interval '5 minutes' AS
      in_time FROM dk_ambient_scribe_sessions WHERE id = ${session}`;
    expect(row).toMatchObject({ wipe_reason: 'extracted', in_time: true });

    // Google got one request with the sound, and one for the sign-in.
    expect(sent.map((r) => r.url)).toEqual([TOKEN_URL, MODEL_URL]);
    const request = recordings()[0];
    expect(request?.init?.redirect).toBe('manual');
    expect(Object.keys(request?.init?.headers ?? {}).sort()).toEqual([
      'authorization',
      'content-type',
    ]);
    const body = JSON.parse(String(request?.init?.body)) as {
      contents: { parts: ({ text: string } | { inlineData: { data: string } })[] }[];
      systemInstruction: { parts: { text: string }[] };
    };
    expect(Object.keys(body).sort()).toEqual(['contents', 'generationConfig', 'systemInstruction']);
    expect(body.systemInstruction.parts).toEqual([{ text: SCRIBE_SYSTEM_PROMPT }]);
    expect(body.contents).toHaveLength(1);
    const [sound, words] = body.contents[0]?.parts ?? [];
    expect(body.contents[0]?.parts).toHaveLength(2);
    const [brand] = await s.patient`SELECT brand_name FROM drugs_master WHERE id = ${w.a.drugId}`;
    // Word for word: the fixed prompt, the doctor's saved names, the fixed spelling list. No more.
    expect((words as { text: string }).text).toBe(
      `${AUDIO_EXTRACT_PROMPT}\nDoctor's formulary: ${String(brand?.brand_name)}` +
        spellingLine({ spellings: COMMON_BRANDS }),
    );

    const [patient] =
      await s.patient`SELECT full_name, phone FROM patients WHERE id = ${w.a.patientId}`;
    const [clinic] = await s.control`SELECT name, slug FROM clinics WHERE id = ${w.a.clinicId}`;
    const [doctor] = await s.control`SELECT full_name, email FROM users WHERE id = ${w.a.doctorId}`;
    const all = JSON.stringify([request, body]);
    const soundText = Buffer.from(
      (sound as { inlineData: { data: string } }).inlineData.data,
      'base64',
    ).toString('latin1');
    const secret = [patient, clinic, doctor].flatMap((r) => Object.values(r ?? {}).map(String));
    const ids = [w.a.patientId, w.a.clinicId, w.a.encounterId, w.a.doctorId, session];
    expect(secret.length).toBe(6);
    for (const word of [...secret, ...ids]) {
      expect(all).not.toContain(word);
      expect(soundText).not.toContain(word);
    }

    // The call was written down and settled with what Google counted.
    const [call] = await calls(w.a);
    const usage = { inputTokens: 5_000, outputTokens: 1_000 };
    expect(call?.cost_paise).toBe(googleCostPaise(MODEL, usage));
    expect(call?.settled_at).not.toBeNull();
  });

  it('dictation takes the same path, in one step from sound', async () => {
    await setSwitch(w.a);
    const res = await dictate(w.a);
    expect(res.status).toBe(200);
    const { draft } = (await res.json()) as { draft: { review: { flags: string[] }[] } };
    for (const r of draft.review) expect(r.flags).toContain('QUOTE_UNCHECKED');
    expect(recordings().map((r) => r.url)).toEqual([MODEL_URL]);
    expect(await calls(w.a)).toHaveLength(1);
  });

  it('when Google fails, the sound is wiped and the reserved cost still counts', async () => {
    await setSwitch(w.a);
    google = 'down';
    const session = randomUUID();
    await chunk(w.a, session);
    const res = await finish(w.a, session);
    expect(res.status).toBe(502);
    expect(await storage.list('')).toEqual([]);
    const [call] = await calls(w.a);
    expect(call?.settled_at).toBeNull();
    expect(call?.cost_paise).toBeGreaterThan(0);
  });
});

describe('each condition refuses the sound, in the database and in the server', () => {
  const CASES: [GoogleRefusal, () => Promise<unknown>][] = [
    ['google_agreement_missing', () => undo(w.a, 'agreement_in_use = false')],
    ['google_consent_form_missing', () => undo(w.a, 'consent_in_use = false')],
    ['google_memory_on', () => undo(w.a, 'memory_copy_off = false')],
    ['google_test_missing', () => recordTest(w.a, { hallucinated: 1 })],
    ['google_test_missing', () => recordTest(w.a, { fn: 20 })],
    ['google_test_missing', () => recordTest(w.a, { reading: 'text_first' })],
    [
      'google_limit_reached',
      () => s.control`INSERT INTO google_scribe_calls (clinic_id, model_id, seconds, cost_paise)
                      VALUES (${w.a.clinicId}, ${MODEL}, 60, 50000)`,
    ],
  ];
  it.each(CASES)('%s', async (code, breakIt) => {
    await setSwitch(w.a);
    const session = randomUUID();
    expect((await chunk(w.a, session)).status).toBe(201);
    await breakIt();

    expect(await begin(w.a)).toEqual({ refusal: code });
    for (const res of [
      await finish(w.a, session),
      await chunk(w.a, randomUUID()),
      await dictate(w.a),
    ]) {
      expect(res.status).toBe(403);
      expect(await errorOf(res)).toBe(code);
    }
    expect(recordings()).toEqual([]);
    expect(await storage.list('')).toEqual([]);
    expect(GOOGLE_REFUSALS[code]).toMatch(/Type the prescription\.$/);
  });

  it('switching off stops an open recording and new ones at once', async () => {
    await setSwitch(w.a);
    const session = randomUUID();
    await chunk(w.a, session);
    expect((await setSwitch(w.a, { enabled: false })).ok).toBe(true);
    expect(await begin(w.a)).toEqual({ refusal: 'scribe_not_live' });
    const res = await finish(w.a, session);
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe('scribe_not_live');
    expect(await storage.list('')).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('a patient who has not agreed to this notice is never recorded', async () => {
    await setSwitch(w.a);
    const session = randomUUID();
    await chunk(w.a, session);
    for (const answer of [() => consent(w.a, true, '2026-12-v3'), () => consent(w.a, false)]) {
      await answer();
      for (const res of [
        await finish(w.a, session),
        await chunk(w.a, randomUUID()),
        await dictate(w.a),
      ]) {
        expect(res.status).toBe(403);
        expect(await errorOf(res)).toBe('consent_required');
      }
      // The database refuses too, whatever the server forgot.
      const ctx = { userId: w.a.doctorId, clinicId: w.a.clinicId };
      const direct = await asRole(s.patientApp, ctx, (q) =>
        attempt(
          q,
          `INSERT INTO dk_ambient_scribe_sessions (id, clinic_id, encounter_id, created_by)
           VALUES (gen_random_uuid(), $1, $2, $3)`,
          [w.a.clinicId, w.a.encounterId, w.a.doctorId],
        ),
      );
      expect(direct.code).toBe('23514');
      const clip = await asRole(s.patientApp, ctx, (q) =>
        attempt(
          q,
          `INSERT INTO dk_quick_dictate_clips (id, clinic_id, encounter_id, created_by, status, duration_ms)
           VALUES (gen_random_uuid(), $1, $2, $3, 'processing', 0)`,
          [w.a.clinicId, w.a.encounterId, w.a.doctorId],
        ),
      );
      expect(clip.code).toBe('23514');
    }
    expect(sent).toEqual([]);
  });

  it('a recording can not be finished after the consent is taken back', async () => {
    const id = randomUUID();
    await s.patient`INSERT INTO dk_ambient_scribe_sessions (id, clinic_id, encounter_id, created_by)
      VALUES (${id}, ${w.a.clinicId}, ${w.a.encounterId}, ${w.a.doctorId})`;
    await consent(w.a, false);
    const done = await s.patient.begin((q) =>
      attempt(q, 'UPDATE dk_ambient_scribe_sessions SET finished_at = now() WHERE id = $1', [id]),
    );
    expect(done.code).toBe('23514');
  });

  it('the server refuses when the account is missing, free, or runs another model', async () => {
    await setSwitch(w.a);
    const cases: [GoogleRefusal, object][] = [
      ['google_not_connected', { ...ENV, GOOGLE_SCRIBE_SA_KEY_JSON: '' }],
      ['google_not_connected', { ...ENV, GEMINI_DEV_SYNTHETIC_API_KEY: 'made-up' }],
      ['google_not_connected', { ...ENV, GOOGLE_SCRIBE_MODEL_ID: 'gemini-without-a-price' }],
      ['google_test_missing', { ...ENV, GOOGLE_SCRIBE_MODEL_ID: 'gemini-3.5-flash-lite' }],
    ];
    for (const [code, env] of cases) {
      for (const res of [await chunk(w.a, randomUUID(), 0, env), await dictate(w.a, env)]) {
        expect(res.status).toBe(403);
        expect(await errorOf(res)).toBe(code);
      }
    }
    expect(await begin(w.a, w.a.doctorId, 'gemini-3.5-flash-lite')).toEqual({
      refusal: 'google_test_missing',
    });
    expect(sent).toEqual([]);
  });

  it('with little of the limit left an open recording may finish, but none may start', async () => {
    await setSwitch(w.a);
    const session = randomUUID();
    await chunk(w.a, session);
    await s.control`INSERT INTO google_scribe_calls (clinic_id, model_id, seconds, cost_paise)
                    VALUES (${w.a.clinicId}, ${MODEL}, 60, 49000)`;
    const refused = await chunk(w.a, randomUUID());
    expect(refused.status).toBe(403);
    expect(await errorOf(refused)).toBe('google_limit_reached');
    expect((await finish(w.a, session)).status).toBe(200);
  });

  it("last month's spending does not count", async () => {
    await setSwitch(w.a);
    await s.control`INSERT INTO google_scribe_calls (clinic_id, model_id, seconds, cost_paise, started_at)
      VALUES (${w.a.clinicId}, ${MODEL}, 60, 50000,
              date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'
                - interval '1 second')`;
    expect(await begin(w.a)).toHaveProperty('call_id');
  });

  it('only a doctor or the owner of the clinic can begin or settle a call', async () => {
    await setSwitch(w.a);
    await expect(begin(w.a, w.b.doctorId)).rejects.toMatchObject({ code: '42501' });
    await expect(begin(w.a, w.outsiderId)).rejects.toMatchObject({ code: '42501' });
    const { call_id } = await begin(w.a);
    const settle = (c: ClinicWorld, paise: number) =>
      asRole(
        s.controlApp,
        { userId: c.doctorId, clinicId: c.clinicId },
        (q) => q`SELECT app.google_scribe_settle(${call_id ?? null}::uuid, ${paise})`,
      );
    await settle(w.b, 1);
    expect((await calls(w.a))[0]?.cost_paise).toBe(100);
    await settle(w.a, 7);
    await settle(w.a, 1);
    expect((await calls(w.a))[0]?.cost_paise).toBe(7);
  });
});

describe('the switch in the database', () => {
  it('needs every condition, whoever asks', async () => {
    const cases: [Partial<typeof READY>, string][] = [
      [{ agreement_in_use: false }, 'google_agreement_missing'],
      [{ consent_in_use: false }, 'google_consent_form_missing'],
      [{ memory_copy_off: false }, 'google_memory_on'],
      [{ model_id: 'gemini-3.5-flash-lite' }, 'google_test_missing'],
    ];
    for (const [over] of cases) {
      for (const by of ['admin', 'owner'] as const) {
        expect((await setSwitch(w.a, over, by)).code).toBe('23514');
      }
    }
    // A passing test on the India path does not open this one.
    await s.control`DELETE FROM clinic_google_scribe`;
    await recordTest(w.b, { mode: 'vertex_mumbai' });
    expect((await setSwitch(w.b)).code).toBe('23514');
  });

  it('goes on without a passed test only where a Super Admin switched the test off (T-191)', async () => {
    const voiceTest = (c: ClinicWorld, off: boolean) =>
      s.control`INSERT INTO clinic_check_changes (clinic_id, check_id, off, reason, changed_by)
                VALUES (${c.clinicId}, 'voice_test', ${off}, ${off ? 'A made-up reason' : null},
                        ${w.superAdminId})`;
    const status = async () =>
      (
        await withClinic(control.db, { userId: w.a.doctorId, clinicId: w.a.clinicId }, (tx) =>
          getScribeMode(tx, w.a.clinicId),
        )
      ).google;
    await recordTest(w.a, { hallucinated: 1 });
    expect((await setSwitch(w.a)).code).toBe('23514');

    await voiceTest(w.a, true);
    // Only this clinic, and only the test: everything else is still needed.
    await recordTest(w.b, { hallucinated: 1 });
    expect((await setSwitch(w.b)).code).toBe('23514');
    for (const over of [
      { agreement_in_use: false },
      { consent_in_use: false },
      { memory_copy_off: false },
    ]) {
      expect((await setSwitch(w.a, over)).code).toBe('23514');
    }
    expect((await setSwitch(w.a)).ok).toBe(true);
    expect(await status()).toMatchObject({ refusal: null, startRefusal: null, untested: true });
    const session = randomUUID();
    expect((await chunk(w.a, session)).status).toBe(201);
    expect((await finish(w.a, session)).status).toBe(200);
    expect(recordings()).toHaveLength(1);

    // A patient who takes the agreement back is still never recorded.
    await consent(w.a, false);
    expect((await chunk(w.a, randomUUID())).status).toBe(403);
    await consent(w.a, true);

    // Needed again: voice stops at once, though the switch is still on.
    await voiceTest(w.a, false);
    expect(await status()).toMatchObject({ refusal: 'google_test_missing', untested: true });
    expect((await begin(w.a)).refusal).toBe('google_test_missing');
    expect((await chunk(w.a, randomUUID())).status).toBe(403);
    expect(recordings()).toHaveLength(1);
  });

  it('is on for at most two clinics, also when three ask at the same moment', async () => {
    const more = await Promise.all([8, 9].map((n) => makeClinic(s, `G${n}`, n)));
    const all = [w.a, ...more];
    for (const c of more) await recordTest(c);
    const results = await Promise.all(
      all.map((c, i) => setSwitch(c, {}, i === 0 ? 'admin' : 'owner')),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    expect(results.filter((r) => r.code === '23514')).toHaveLength(1);
    const on = await s.control`SELECT clinic_id FROM clinic_google_scribe WHERE enabled`;
    expect(on).toHaveLength(2);
  });

  it('only a Super Admin sees or changes it; the clinic learns only whether voice works', async () => {
    await setSwitch(w.a);
    const ctx = { userId: w.a.ownerId, clinicId: w.a.clinicId };
    await asRole(s.controlApp, ctx, async (q) => {
      expect(await q`SELECT * FROM clinic_google_scribe`).toHaveLength(0);
      expect(await q`SELECT * FROM google_scribe_calls`).toHaveLength(0);
      const off = await attempt(q, 'UPDATE clinic_google_scribe SET enabled = false');
      expect(off.count).toBe(0);
    });
    const status = async (c: ClinicWorld, userId: string) =>
      (
        await withClinic(control.db, { userId, clinicId: c.clinicId }, (tx) =>
          getScribeMode(tx, w.a.clinicId),
        )
      ).google;
    expect(await status(w.a, w.a.ownerId)).toEqual({
      modelId: MODEL,
      refusal: null,
      startRefusal: null,
      testOnly: true,
      untested: false,
    });
    expect(await status(w.b, w.b.ownerId)).toBeNull();
  });

  it('a clinic uses one path: the India scribe goes off and can not be put back on', async () => {
    await recordTest(w.a, { mode: 'vertex_mumbai' });
    const [run] = await s.control`SELECT id FROM scribe_eval_runs WHERE clinic_id = ${w.a.clinicId}
                                   ORDER BY recorded_at DESC LIMIT 1`;
    const india = () =>
      s.control.begin((q) =>
        attempt(
          q,
          `INSERT INTO clinic_scribe_settings (clinic_id, live, eval_run_id) VALUES ($1, true, $2)
           ON CONFLICT (clinic_id) DO UPDATE SET live = true, eval_run_id = EXCLUDED.eval_run_id`,
          [w.a.clinicId, run?.id as string],
        ),
      );
    expect((await india()).ok).toBe(true);
    expect((await setSwitch(w.a)).ok).toBe(true);
    const [row] =
      await s.control`SELECT live FROM clinic_scribe_settings WHERE clinic_id = ${w.a.clinicId}`;
    expect(row?.live).toBe(false);
    expect((await india()).code).toBe('23514');
  });

  it('going on real data switches it off and takes the confirmations away', async () => {
    await setSwitch(w.a);
    try {
      await s.control`UPDATE system_settings SET data_mode = 'real' WHERE id = 1`;
      const [row] =
        await s.control`SELECT enabled, agreement_in_use, consent_in_use, memory_copy_off
        FROM clinic_google_scribe WHERE clinic_id = ${w.a.clinicId}`;
      expect(row).toEqual({
        enabled: false,
        agreement_in_use: false,
        consent_in_use: false,
        memory_copy_off: true,
      });
    } finally {
      await s.control`UPDATE system_settings SET data_mode = 'synthetic' WHERE id = 1`;
    }
  });
});

describe('the admin page', () => {
  const path = () => `/api/admin/clinics/${w.a.clinicId}/google-scribe`;
  const ALL = {
    enabled: true,
    monthly_limit_inr: 500,
    agreement_in_use: true,
    consent_in_use: true,
    memory_copy_off: true,
  };
  type Answer = { error?: string; google?: Record<string, unknown> } & Record<string, unknown>;
  const put = async (body: object, env: object = ENV) => {
    const init = {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    };
    const res = await app.request(path(), init, env);
    return { status: res.status, body: (await res.json()) as Answer };
  };
  beforeEach(() => {
    adminSession = {
      user: {
        id: w.superAdminId,
        email: 'admin@example.test',
        full_name: 'Test Admin',
        phone: null,
        is_super_admin: true,
        two_factor_enabled: true,
      },
      memberships: [],
      activeClinicId: null,
      activeRole: null,
      totp_verified_at: new Date(),
    };
  });
  afterAll(() => {
    adminSession = null;
  });

  it('says in words why the switch can not go on', async () => {
    const cases: [object, object, RegExp][] = [
      [{ ...ALL, agreement_in_use: false }, ENV, /clinic agreement as in use first/],
      [{ ...ALL, consent_in_use: false }, ENV, /patient notice as in use first/],
      [{ ...ALL, memory_copy_off: false }, ENV, /temporary copy as switched off first/],
      [{ ...ALL, monthly_limit_inr: null }, ENV, /monthly limit first/],
      [ALL, { APP_ENV: 'test' }, /account’s settings first/],
      [ALL, { ...ENV, GOOGLE_SCRIBE_MODEL_ID: 'gemini-3.8-flash' }, /voice test has not passed/],
    ];
    for (const [body, env, why] of cases) {
      const res = await put(body, env);
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(why);
    }
    expect(await s.control`SELECT 1 FROM clinic_google_scribe WHERE enabled`).toHaveLength(0);
  });

  it('switches on and off, keeps History, and shows minutes and rupees', async () => {
    expect((await put(ALL)).body.google).toMatchObject({
      enabled: true,
      connected: true,
      model: MODEL,
    });
    await s.control`INSERT INTO google_scribe_calls (clinic_id, model_id, seconds, cost_paise)
                    VALUES (${w.a.clinicId}, ${MODEL}, 600, 1150)`;
    // A new limit alone is saved also when the test no longer passes.
    await recordTest(w.a, { hallucinated: 1 });
    expect((await put({ ...ALL, monthly_limit_inr: 900 })).body.google).toMatchObject({
      enabled: true,
      monthly_limit_inr: 900,
      test_passed: false,
      minutes_this_month: 10,
      spent_inr_this_month: 12,
    });
    const off = await put({ ...ALL, consent_in_use: false });
    expect(off.body.google).toMatchObject({ enabled: false, consent_in_use: false });
    const [row] = await s.control`SELECT action, actor_user_id, metadata FROM platform_audit_events
      WHERE target = ${`clinic:${w.a.clinicId}`} ORDER BY created_at DESC LIMIT 1`;
    expect(row).toMatchObject({
      action: 'clinic.google_scribe_updated',
      actor_user_id: w.superAdminId,
      metadata: { before: { enabled: true }, after: { enabled: false, consent_in_use: false } },
    });
  });

  it('checks the account with a made-up sentence and never shows the key', async () => {
    const check = async (env: object) => {
      const res = await app.request('/api/admin/google-scribe/check', { method: 'POST' }, env);
      const text = await res.text();
      expect(text).not.toContain('PRIVATE KEY');
      return JSON.parse(text) as { accepted: boolean; problem: string | null };
    };
    expect(await check(ENV)).toMatchObject({ accepted: true, problem: null });
    expect(String(recordings()[0]?.init?.body)).not.toContain('inlineData');
    google = 'down';
    expect((await check(ENV)).problem).toMatch(/did not accept/);
    const free = await check({ ...ENV, GEMINI_DEV_SYNTHETIC_API_KEY: 'made-up-key' });
    expect(free.problem).toMatch(/remove it/);
    expect(free.problem).not.toContain('made-up-key');
  });
});
