import {
  createDockRouter,
  createStaticEntitlements,
  type DockAiProvider,
  type DockEnv,
} from '@clinic-os/dock-sdk/server';
import type { RxDraft } from '@clinic-os/schemas';
import { joinWebm, ScribeDraftSchema, type MasterDrug, type ScribeDraft } from '@clinic-os/scribe';
import { AiError, createScribeProvider, MockProvider, type FetchLike } from '@clinic-os/station/ai';
import { IntegrationModeError } from '@clinic-os/station/integrations';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { Hono } from 'hono';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createAmbientScribeApi, createRecordingKeys, defaultDeps } from '../api';
import { createScribeExtractor } from '../api/extraction';
import { AUDIO_ROOT } from '../api/keys';
import { createMemoryScribeStore } from '../api/repo';
import { CLINIC_A, ENC_A, SESSION, USER_A, chunk, finish, putChunk } from './helpers';

const SAMPLE_DRUGS: MasterDrug[] = [
  {
    id: '00000000-0000-4000-8000-00000000d001',
    brand: 'Dolo 650',
    genericSalt: 'Paracetamol 650 mg',
    strength: '650 mg',
    form: 'tablet',
    schedule: null,
    ingredients: [{ salt: 'paracetamol', strength_mg: 650 }],
    drugClasses: ['analgesic'],
  },
  {
    id: '00000000-0000-4000-8000-00000000d002',
    brand: 'Augmentin 625',
    genericSalt: 'Amoxicillin 500 mg + Clavulanic Acid 125 mg',
    strength: '625 mg',
    form: 'tablet',
    schedule: 'H',
    ingredients: [
      { salt: 'amoxicillin', strength_mg: 500 },
      { salt: 'clavulanic acid', strength_mg: 125 },
    ],
    drugClasses: ['penicillin'],
  },
];

function makeStationApp(
  opts: {
    storage?: ReturnType<typeof createMemoryStorage> | null;
    resolveAiProvider?: () => Promise<DockAiProvider>;
    drugs?: MasterDrug[];
    allergies?: string[];
    formulary?: string[];
  } = {},
) {
  const storage = opts.storage === undefined ? createMemoryStorage() : opts.storage;
  const store = createMemoryScribeStore({
    drugs: opts.drugs ?? SAMPLE_DRUGS,
    rules: {
      max_daily_mg: { paracetamol: 4000 },
      allergy_map: { penicillin: ['amoxicillin'] },
    },
  });
  store.encounterContexts.set(`${CLINIC_A}/${ENC_A}`, {
    encounterId: ENC_A,
    patientId: '00000000-0000-4000-8000-000000000p01',
    doctorId: USER_A,
    patient: {
      age_years: 34,
      weight_kg: 68,
      allergies: opts.allergies ?? ['penicillin'],
    },
    formulary: opts.formulary ?? ['Dolo 650', 'Augmentin 625'],
  });
  store.consents.set(`${CLINIC_A}/${ENC_A}`, { granted: true, noticeVersion: '2026-12-v1' });
  const repo = store.forRequest({ clinicId: CLINIC_A, userId: USER_A });
  const api = createAmbientScribeApi({
    keys: createRecordingKeys(),
    ...defaultDeps,
    scribeLive: () => Promise.resolve(true),
    repo: () => repo,
  });

  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('clinic', { clinicId: CLINIC_A, userId: USER_A });
    c.set('role', 'doctor');
    if (opts.storage !== undefined) c.set('storage', storage);
    else c.set('storage', storage);
    if (opts.resolveAiProvider) c.set('resolveAiProvider', opts.resolveAiProvider);
    await next();
  });
  app.route(
    '/api/d/ambient-scribe',
    createDockRouter(api, createStaticEntitlements({ enabled: ['ambient-scribe'] })),
  );
  return { app, storage, store };
}

describe('ambient-scribe Station ports & @clinic-os/scribe wiring (T-034)', () => {
  it('uses Station c.var.storage and fails closed (503) when c.var.storage is null', async () => {
    const nullStorage = makeStationApp({ storage: null });
    const resNull = await putChunk({ app: nullStorage.app } as Parameters<typeof putChunk>[0], 0);
    expect(resNull.status).toBe(503);
    expect(await resNull.json()).toEqual({ error: 'storage_unavailable' });

    const withStorage = makeStationApp();
    const resOk = await putChunk({ app: withStorage.app } as Parameters<typeof putChunk>[0], 0);
    expect(resOk.status).toBe(201);
    expect(await withStorage.storage?.list(AUDIO_ROOT)).toHaveLength(1);
  });

  it('completes /finish under AI_MODE=vertex_mumbai with mocked Vertex fetch, returns ScribeDraft, persists ai_draft_rx, and wipes audio', async () => {
    const rxDraft: RxDraft = {
      chief_complaints: [
        {
          text: 'Fever and sore throat',
          source_quote: 'Gale mein dard aur bukhar hai',
          confidence: 0.94,
        },
      ],
      diagnosis: [
        {
          text: 'Acute pharyngitis',
          certainty: 'provisional',
          source_quote: 'Throat infection lag raha hai',
          confidence: 0.88,
        },
      ],
      investigations: [],
      advice: [{ text: 'Warm salt water gargles', source_quote: 'Garam paani se garare kijiye' }],
      prior_meds_mentioned_not_prescribed: [],
      follow_up: { after_days: 3, condition: null, source_quote: 'Teen din baad milna' },
      audio_quality: 'ok',
      medications: [
        {
          brand: 'Augmentin 625',
          generic_salt: null,
          dose: '1 tablet',
          frequency: 'BD',
          duration: { value: 5, unit: 'days' },
          route: 'oral',
          instructions: 'after food',
          source_quote: 'Augmentin 625 ek goli subah shaam paanch din khane ke baad',
          confidence: 0.96,
        },
      ],
    };

    const vertexFetch = vi.fn<FetchLike>((input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      expect(url).toContain('asia-south1-aiplatform.googleapis.com');
      const bodyText = typeof init?.body === 'string' ? init.body : '';
      const isExtract = bodyText.includes('responseJsonSchema');
      const reply = isExtract
        ? JSON.stringify(rxDraft)
        : [
            'PATIENT: Gale mein dard aur bukhar hai.',
            'DOCTOR: Throat infection lag raha hai. Augmentin 625 ek goli subah shaam paanch din khane ke baad. Garam paani se garare kijiye. Teen din baad milna.',
          ].join('\n');
      return Promise.resolve(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: reply }] } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    });

    const { app, storage, store } = makeStationApp({
      resolveAiProvider: () =>
        Promise.resolve(
          createScribeProvider(
            {
              AI_MODE: 'vertex_mumbai',
              GCP_PROJECT_ID: 'clinic-os-mumbai-test',
              GCP_ACCESS_TOKEN: 'ya29.test-synthetic-token',
              VERTEX_MODEL_ID: 'gemini-2.5-flash',
            },
            { fetch: (input, init) => vertexFetch(input, init) },
          ),
        ),
    });

    expect((await putChunk({ app } as Parameters<typeof putChunk>[0], 0)).status).toBe(201);
    const res = await finish({ app } as Parameters<typeof finish>[0], [0]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { draft: ScribeDraft; wiped: boolean };
    expect(body.wiped).toBe(true);
    expect(ScribeDraftSchema.safeParse(body.draft).success).toBe(true);
    expect(body.draft.provider).toBe('vertex:gemini-2.5-flash');
    expect(body.draft.rx.medications[0]?.brand).toBe('Augmentin 625');
    expect(body.draft.rx.medications[0]?.generic_salt).toBe(
      'Amoxicillin 500 mg + Clavulanic Acid 125 mg',
    );
    // Penicillin allergy from patient context triggers deterministic ALLERGY block alert.
    expect(body.draft.alerts.some((a) => a.code === 'ALLERGY' && a.severity === 'block')).toBe(
      true,
    );
    expect(body.draft.approvable_as_is).toBe(false);

    // Persisted as version 1 ai_draft_rx when absent, and audio wiped immediately.
    expect(store.prescriptions.get(`${CLINIC_A}/${ENC_A}`)).toEqual(body.draft);
    expect(await storage?.list(AUDIO_ROOT)).toEqual([]);
    expect(store.audit.at(-1)?.metadata.reason).toBe('extracted');
    // One question from sound to prescription, and every row waits for the doctor.
    expect(vertexFetch).toHaveBeenCalledTimes(1);
    expect(body.draft.review.every((r) => r.flags.includes('QUOTE_UNCHECKED'))).toBe(true);
  });

  it('sends a long visit to the model as one recording, with no database step open', async () => {
    const piece = (n: number) =>
      new Uint8Array(
        readFileSync(
          new URL(`../../../packages/scribe/test/fixtures/piece-${n}.webm`, import.meta.url),
        ),
      );
    const heard: Uint8Array[] = [];
    const steps: string[] = [];
    const mock = new MockProvider();
    const store = createMemoryScribeStore({ drugs: SAMPLE_DRUGS });
    store.encounters.add(`${CLINIC_A}/${ENC_A}`);
    const repo = store.forRequest({ clinicId: CLINIC_A, userId: USER_A });
    const extractor = createScribeExtractor({
      resolveProvider: () => ({
        id: 'mock',
        network: false,
        transcribe: (audio, mime) => {
          steps.push('model');
          heard.push(audio.slice());
          return mock.transcribe(audio, mime);
        },
        extract: (t) => {
          steps.push('model');
          return mock.extract(t);
        },
      }),
      repo: {
        ...repo,
        withExtractionDeps: async (doctorId, fn) => {
          steps.push('database opened');
          const out = await repo.withExtractionDeps(doctorId, fn);
          steps.push('database closed');
          return out;
        },
      },
    });
    await extractor.extract({
      clinicId: CLINIC_A,
      encounterId: ENC_A,
      sessionId: SESSION,
      chunks: [0, 1, 2].map((seq) => ({ seq, bytes: piece(seq), mimeType: 'audio/webm' })),
    });
    expect(heard[0]).toEqual(joinWebm([piece(0), piece(1), piece(2)]));
    expect(steps).toEqual(['model', 'model', 'database opened', 'database closed']);
  });

  describe('Finish asked again because the connection dropped (T-122)', () => {
    const as = (app: Hono<DockEnv>) => ({ app }) as Parameters<typeof finish>[0];

    it('gives the same draft without asking the model again', async () => {
      const resolve = vi.fn(() => Promise.resolve(new MockProvider()));
      const { app } = makeStationApp({ resolveAiProvider: resolve });
      await putChunk(as(app), 0);
      const first = await (await finish(as(app), [0])).json();
      const again = await finish(as(app), [0]);
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual(first);
      expect(resolve).toHaveBeenCalledTimes(1);
    });

    it('says busy while the model is still thinking, so the browser waits', async () => {
      let answer: (p: MockProvider) => void = () => undefined;
      const { app } = makeStationApp({
        resolveAiProvider: () => new Promise<MockProvider>((r) => (answer = r)),
      });
      await putChunk(as(app), 0);
      const first = finish(as(app), [0]);
      await vi.waitFor(async () => expect((await finish(as(app), [0])).status).toBe(504));
      answer(new MockProvider());
      expect((await first).status).toBe(200);
    });

    it('repeats a failure as the same failure', async () => {
      const { app } = makeStationApp({
        resolveAiProvider: () => Promise.reject(new Error('model down')),
      });
      await putChunk(as(app), 0);
      expect((await finish(as(app), [0])).status).toBe(502);
      const again = await finish(as(app), [0]);
      expect([again.status, await again.json()]).toEqual([
        502,
        { error: 'extraction_failed', wiped: true },
      ]);
    });

    it('never hands over an older draft of the same visit', async () => {
      const { app, store } = makeStationApp({
        resolveAiProvider: () => Promise.resolve(new MockProvider()),
      });
      await putChunk(as(app), 0);
      await finish(as(app), [0]);
      store.savedAt.set(`${CLINIC_A}/${ENC_A}`, 0);
      expect((await finish(as(app), [0])).status).toBe(409);
    });
  });

  it('skips saving version 1 when ai_draft_rx already exists on the encounter', async () => {
    const existingDraft: ScribeDraft = {
      version: 1,
      provider: 'mock',
      moved_to_prior_meds: 0,
      approvable_as_is: true,
      alerts: [],
      rx: {
        chief_complaints: [],
        diagnosis: [],
        investigations: [],
        advice: [],
        prior_meds_mentioned_not_prescribed: [],
        follow_up: null,
        audio_quality: 'ok',
        medications: [],
      },
      review: [],
    };
    const { app, store } = makeStationApp({
      resolveAiProvider: () => Promise.resolve(new MockProvider()),
    });
    store.prescriptions.set(`${CLINIC_A}/${ENC_A}`, existingDraft);

    expect((await putChunk({ app } as Parameters<typeof putChunk>[0], 0)).status).toBe(201);
    const res = await finish({ app } as Parameters<typeof finish>[0], [0]);
    expect(res.status).toBe(200);
    // Existing v1 prescription stays intact.
    expect(store.prescriptions.get(`${CLINIC_A}/${ENC_A}`)).toEqual(existingDraft);
  });

  it('maps IntegrationModeError and AiError(config/residency) to 503 extraction_unavailable and zeroes audio buffers', async () => {
    for (const thrown of [
      new IntegrationModeError('gemini_dev is refused in real data mode'),
      new AiError('residency', 'non-India region blocked'),
      new AiError('config', 'GCP_PROJECT_ID is not set'),
    ]) {
      const { app, storage, store } = makeStationApp({
        resolveAiProvider: () => Promise.reject(thrown),
      });
      await putChunk({ app } as Parameters<typeof putChunk>[0], 0);
      const res = await finish({ app } as Parameters<typeof finish>[0], [0]);
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'extraction_unavailable', wiped: true });
      expect(await storage?.list(AUDIO_ROOT)).toEqual([]);
      expect(store.sessions.get(SESSION)?.wipeReason).toBe('extraction_failed');
    }

    // Direct buffer zeroing check on createScribeExtractor (success and failure).
    const store = createMemoryScribeStore();
    store.encounters.add(`${CLINIC_A}/${ENC_A}`);
    const repo = store.forRequest({ clinicId: CLINIC_A, userId: USER_A });

    const okBytes = chunk(0);
    const okExtractor = createScribeExtractor({
      resolveProvider: () => new MockProvider(),
      repo,
    });
    await okExtractor.extract({
      clinicId: CLINIC_A,
      encounterId: ENC_A,
      sessionId: SESSION,
      chunks: [{ seq: 0, bytes: okBytes, mimeType: 'audio/webm' }],
    });
    expect(okBytes.every((b) => b === 0)).toBe(true);

    const errBytes = chunk(1);
    const failExtractor = createScribeExtractor({
      resolveProvider: () => ({
        id: 'leaky',
        network: false,
        transcribe: () => Promise.reject(new Error('SYNTHAUDIO transcript leaked')),
        extract: () => Promise.reject(new Error('SYNTHAUDIO')),
      }),
      repo,
    });
    await expect(
      failExtractor.extract({
        clinicId: CLINIC_A,
        encounterId: ENC_A,
        sessionId: SESSION,
        chunks: [{ seq: 1, bytes: errBytes, mimeType: 'audio/webm' }],
      }),
    ).rejects.toThrow('extraction_failed');
    expect(errBytes.every((b) => b === 0)).toBe(true);
  });
});
