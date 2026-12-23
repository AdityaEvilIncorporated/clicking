import {
  createDockRouter,
  createStaticEntitlements,
  type DockAiProvider,
  type DockEnv,
  type DockVariables,
} from '@clinic-os/dock-sdk/server';
import type { Role, RxDraft } from '@clinic-os/schemas';
import { ScribeDraftSchema, type MasterDrug, type ScribeDraft } from '@clinic-os/scribe';
import { AiError, MockProvider, type ScribeProvider } from '@clinic-os/station/ai';
import {
  IntegrationConfigError,
  IntegrationModeError,
  IntegrationRegistry,
} from '@clinic-os/station/integrations';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import {
  buildRepeatLastDraft,
  canApproveRepeatedDraft,
  confirmRepeatedDose,
  createEmptyRxDraft,
  createMemoryQuickDictateStore,
  createQuickDictateApi,
  defaultDeps,
  MAX_CLIP_BYTES,
  MAX_CLIP_MS,
  MAX_WIPE_MS,
  mergeDictatedDraft,
  type MemoryQuickDictateStore,
} from '../api';
import { manifest } from '../manifest';

const CLINIC_A = '00000000-0000-4000-8000-0000000000a1';
const USER_A = '00000000-0000-4000-8000-000000000001';
const PATIENT_A = '00000000-0000-4000-8000-0000000010a1';
const ENCOUNTER_A = '00000000-0000-4000-8000-0000000020a1';
const PRIOR_ENCOUNTER_A = '00000000-0000-4000-8000-0000000020a0';
const PRIOR_RX_ID = '00000000-0000-4000-8000-0000000030a0';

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

const DICTATED_TRANSCRIPT = {
  text: 'DOCTOR: Bukhar hai 2 din se. Dolo 650 1 tablet BD 3 din ke liye khane ke baad le lijiye. Pani zyada pijiye.',
};

const DICTATED_RAW_DRAFT: RxDraft = {
  chief_complaints: [
    { text: 'Fever for 2 days', source_quote: 'Bukhar hai 2 din se', confidence: 0.96 },
  ],
  diagnosis: [],
  investigations: [],
  advice: [{ text: 'Increase fluid intake', source_quote: 'Pani zyada pijiye' }],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: { after_days: 3, condition: null, source_quote: '3 din ke liye' },
  audio_quality: 'ok',
  medications: [
    {
      brand: 'Dolo 650',
      generic_salt: null,
      dose: '1 tablet',
      frequency: 'BD',
      duration: { value: 3, unit: 'days' },
      route: 'oral',
      instructions: 'after food',
      source_quote: 'Dolo 650 1 tablet BD 3 din ke liye khane ke baad le lijiye',
      confidence: 0.95,
    },
  ],
};

const APPROVED_PRIOR_RX: RxDraft = {
  chief_complaints: [{ text: 'Hypertension follow-up', source_quote: null, confidence: null }],
  diagnosis: [
    {
      text: 'Essential hypertension',
      certainty: 'confirmed',
      source_quote: 'BP high hai',
      confidence: 0.9,
    },
  ],
  investigations: [{ name: 'Serum Creatinine', source_quote: 'Creatinine karwa lo' }],
  advice: [{ text: 'Low salt diet', source_quote: 'Namak kam khayein' }],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: { after_days: 30, condition: null, source_quote: null },
  audio_quality: 'ok',
  medications: [
    {
      brand: 'Telma 40',
      generic_salt: 'Telmisartan 40 mg',
      dose: '1 tablet',
      frequency: 'OD',
      duration: { value: 30, unit: 'days' },
      route: 'oral',
      instructions: 'morning',
      source_quote: 'Telma 40 roz subah ek goli 30 din',
      confidence: 0.97,
    },
    {
      brand: 'Amlokind 5',
      generic_salt: 'Amlodipine 5 mg',
      dose: '1 tablet',
      frequency: 'OD',
      duration: { value: 30, unit: 'days' },
      route: 'oral',
      instructions: 'evening',
      source_quote: 'Amlokind 5 shaam ko',
      confidence: 0.91,
    },
  ],
};

function makeHarness(
  opts: {
    enabled?: string[];
    provider?: ScribeProvider;
    useDefaultProvider?: boolean;
    resolveAiProvider?: DockVariables['resolveAiProvider'];
    store?: MemoryQuickDictateStore;
    role?: Role;
    /** Latest voice consent; null = never recorded. */
    consent?: boolean | null;
    now?: () => number;
  } = {},
) {
  let clock = 1_766_300_000_000;
  const now = opts.now ?? (() => clock);
  const store =
    opts.store ??
    createMemoryQuickDictateStore({
      now,
      drugs: SAMPLE_DRUGS,
      rules: {
        max_daily_mg: { paracetamol: 4000 },
        allergy_map: { penicillin: ['amoxicillin'] },
      },
    });
  if (store.encounters.size === 0) {
    store.addEncounter({
      clinicId: CLINIC_A,
      encounterId: ENCOUNTER_A,
      patientId: PATIENT_A,
      doctorId: USER_A,
      patient: { age_years: 34, weight_kg: 68, allergies: ['penicillin'] },
    });
  }
  if (opts.consent !== null) {
    store.consents.set(`${CLINIC_A}/${PATIENT_A}`, {
      granted: opts.consent ?? true,
      noticeVersion: '2026-12-v1',
    });
  }
  const provider =
    opts.provider ??
    new MockProvider({ transcript: DICTATED_TRANSCRIPT, draft: DICTATED_RAW_DRAFT });

  let seq = 0;
  const dockApi = createQuickDictateApi({
    repo: (c) => {
      const ctx = c.get('clinic');
      if (!ctx) throw new Error('missing clinic');
      return store.forRequest(ctx);
    },
    provider: opts.useDefaultProvider ? defaultDeps.provider : () => provider,
    now,
    newId: () => `00000000-0000-4000-8000-00000000c00${++seq}`,
  });

  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('clinic', { userId: USER_A, clinicId: CLINIC_A });
    c.set('role', opts.role ?? 'doctor');
    if (opts.resolveAiProvider) {
      c.set('resolveAiProvider', opts.resolveAiProvider);
    }
    await next();
  });
  app.route(
    `/api/d/${manifest.id}`,
    createDockRouter(
      dockApi,
      createStaticEntitlements({ enabled: opts.enabled ?? ['quick-dictate'] }),
    ),
  );

  return {
    app,
    store,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('quick-dictate API: entitlement gate and ambient-scribe independence', () => {
  it('returns 200 when quick-dictate is enabled even when ambient-scribe is OFF', async () => {
    // Only quick-dictate enabled; ambient-scribe is completely absent/disabled.
    const { app } = makeHarness({ enabled: ['quick-dictate'] });
    const res = await app.request('/api/d/quick-dictate');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ dock: 'quick-dictate', ok: true });
  });

  it('returns 403 when quick-dictate is disabled', async () => {
    const { app } = makeHarness({ enabled: [] });
    const res = await app.request('/api/d/quick-dictate');
    expect(res.status).toBe(403);
  });
});

describe('POST /api/d/quick-dictate/encounters/:id/dictate', () => {
  it('refuses clips longer than 60 s with 400 clip_too_long (query param and header)', async () => {
    const { app } = makeHarness();
    const resQuery = await app.request(
      `/api/d/quick-dictate/encounters/${ENCOUNTER_A}/dictate?durationMs=${MAX_CLIP_MS + 1}`,
      {
        method: 'POST',
        headers: { 'content-type': 'audio/webm' },
        body: new Uint8Array([1, 2, 3, 4]),
      },
    );
    expect(resQuery.status).toBe(400);
    expect(await resQuery.json()).toEqual({ error: 'clip_too_long' });

    const resHeader = await app.request(`/api/d/quick-dictate/encounters/${ENCOUNTER_A}/dictate`, {
      method: 'POST',
      headers: {
        'content-type': 'audio/webm',
        'x-clip-duration-ms': String(MAX_CLIP_MS + 5000),
      },
      body: new Uint8Array([1, 2, 3, 4]),
    });
    expect(resHeader.status).toBe(400);
    expect(await resHeader.json()).toEqual({ error: 'clip_too_long' });
  });

  it('refuses clips larger than 512 KB with 413 clip_too_large', async () => {
    const { app } = makeHarness();
    const oversized = new Uint8Array(MAX_CLIP_BYTES + 1);
    oversized.fill(7);
    const res = await app.request(
      `/api/d/quick-dictate/encounters/${ENCOUNTER_A}/dictate?durationMs=12000`,
      {
        method: 'POST',
        headers: { 'content-type': 'audio/webm' },
        body: oversized,
      },
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'clip_too_large' });
  });

  it('refuses unsupported media types (415) and empty audio (400)', async () => {
    const { app } = makeHarness();
    const badType = await app.request(
      `/api/d/quick-dictate/encounters/${ENCOUNTER_A}/dictate?durationMs=4000`,
      {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: 'not-audio',
      },
    );
    expect(badType.status).toBe(415);

    const empty = await app.request(
      `/api/d/quick-dictate/encounters/${ENCOUNTER_A}/dictate?durationMs=4000`,
      {
        method: 'POST',
        headers: { 'content-type': 'audio/ogg' },
        body: new Uint8Array(0),
      },
    );
    expect(empty.status).toBe(400);
  });

  it('extracts draft, runs drug matching + deterministic safety checks, and wipes audio immediately', async () => {
    const { app, store } = makeHarness({ enabled: ['quick-dictate'] });
    const audio = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);
    const res = await app.request(
      `/api/d/quick-dictate/encounters/${ENCOUNTER_A}/dictate?durationMs=18500`,
      {
        method: 'POST',
        headers: { 'content-type': 'audio/webm;codecs=opus' },
        body: audio,
      },
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      clipId: string;
      draft: ScribeDraft;
      wipedAt: string;
    };
    expect(body.ok).toBe(true);
    expect(ScribeDraftSchema.safeParse(body.draft).success).toBe(true);
    expect(body.draft.rx.medications[0]?.brand).toBe('Dolo 650');
    expect(body.draft.rx.medications[0]?.generic_salt).toBe('Paracetamol 650 mg');
    expect(body.draft.review[0]?.status).toBe('GREEN');
    expect(body.wipedAt).toBeTruthy();

    // Clip row marked wiped immediately (strictly <= 5 min) + zero-PII audit row written.
    const clip = store.clips.get(body.clipId);
    expect(clip?.status).toBe('wiped');
    expect(clip?.wipedAt).toBe(body.wipedAt);
    expect(clip?.durationMs).toBe(18500);
    expect(store.audit).toHaveLength(1);
    expect(store.audit[0]?.action).toBe('quick_dictate.audio_wiped');
    expect(store.audit[0]?.metadata.wiped_within_ms).toBeLessThanOrEqual(MAX_WIPE_MS);
    expect(store.audit[0]?.metadata.bytes).toBe(audio.byteLength);
  });

  it('runs deterministic allergy safety check on dictated drugs', async () => {
    const allergyProvider = new MockProvider({
      transcript: {
        text: 'DOCTOR: Augmentin 625 1 tablet BD 5 din ke liye.',
      },
      draft: {
        ...createEmptyRxDraft(),
        audio_quality: 'ok',
        medications: [
          {
            brand: 'Augmentin 625',
            generic_salt: null,
            dose: '1 tablet',
            frequency: 'BD',
            duration: { value: 5, unit: 'days' },
            route: 'oral',
            instructions: null,
            source_quote: 'Augmentin 625 1 tablet BD 5 din ke liye',
            confidence: 0.94,
          },
        ],
      },
    });
    const { app } = makeHarness({ provider: allergyProvider });
    const res = await app.request(
      `/api/d/quick-dictate/encounters/${ENCOUNTER_A}/dictate?durationMs=9000`,
      {
        method: 'POST',
        headers: { 'content-type': 'audio/wav' },
        body: new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0]),
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { draft: ScribeDraft };
    expect(body.draft.alerts.some((a) => a.code === 'ALLERGY' && a.severity === 'block')).toBe(
      true,
    );
    expect(body.draft.approvable_as_is).toBe(false);
  });

  it('leaks zero PII into logs, error responses, or audit rows when provider fails', async () => {
    const PII_MARKER = 'SYNTH_PATIENT_RAMESH_9876543210_TRANSCRIPT';
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const failingProvider: ScribeProvider = {
      id: 'mock',
      network: false,
      transcribe: () => Promise.reject(new Error(`upstream failed on: ${PII_MARKER}`)),
      extract: () => Promise.reject(new Error(PII_MARKER)),
    };

    try {
      const { app, store } = makeHarness({ provider: failingProvider });
      const res = await app.request(
        `/api/d/quick-dictate/encounters/${ENCOUNTER_A}/dictate?durationMs=5000`,
        {
          method: 'POST',
          headers: { 'content-type': 'audio/ogg' },
          body: new Uint8Array([1, 2, 3, 4, 5]),
        },
      );
      expect(res.status).toBe(502);
      const rawText = await res.text();
      expect(rawText).not.toContain(PII_MARKER);
      expect(JSON.parse(rawText)).toMatchObject({ error: 'extraction_failed', wiped: true });
      expect(JSON.stringify(store.audit)).not.toContain(PII_MARKER);
      expect(JSON.stringify(store.clips.values())).not.toContain(PII_MARKER);
      expect(consoleSpy).not.toHaveBeenCalled();
      expect(logSpy).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      consoleSpy.mockRestore();
      logSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('returns 503 extraction_unavailable on AiError config/residency and still wipes clip', async () => {
    const configFailProvider: ScribeProvider = {
      id: 'vertex',
      network: true,
      transcribe: () => Promise.reject(new AiError('config', 'GCP_PROJECT_ID is not set')),
      extract: () => Promise.reject(new AiError('config', 'GCP_PROJECT_ID is not set')),
    };
    const { app, store } = makeHarness({ provider: configFailProvider });
    const res = await app.request(
      `/api/d/quick-dictate/encounters/${ENCOUNTER_A}/dictate?durationMs=3000`,
      {
        method: 'POST',
        headers: { 'content-type': 'audio/webm' },
        body: new Uint8Array([9, 8, 7]),
      },
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string; wiped: boolean; clipId: string };
    expect(body.error).toBe('extraction_unavailable');
    expect(body.wiped).toBe(true);
    expect(store.clips.get(body.clipId)?.wipedAt).toBeTruthy();
    expect(store.audit).toHaveLength(1);
  });

  it('uses c.var.resolveAiProvider when present on DockVariables and zeroes audio in finally', async () => {
    let seenAudio: Uint8Array | null = null;
    const dockProvider: DockAiProvider = {
      id: 'station-resolved',
      network: false,
      transcribe: (audio) => {
        seenAudio = audio;
        return Promise.resolve(DICTATED_TRANSCRIPT);
      },
      extract: () => Promise.resolve(DICTATED_RAW_DRAFT),
    };
    const resolveAiProvider = vi.fn<NonNullable<DockVariables['resolveAiProvider']>>(() =>
      Promise.resolve(dockProvider),
    );
    const { app, store } = makeHarness({
      useDefaultProvider: true,
      resolveAiProvider,
    });

    const res = await app.request(
      `/api/d/quick-dictate/encounters/${ENCOUNTER_A}/dictate?durationMs=4200`,
      {
        method: 'POST',
        headers: { 'content-type': 'audio/webm' },
        body: new Uint8Array([11, 22, 33, 44]),
      },
    );

    expect(res.status).toBe(200);
    expect(resolveAiProvider).toHaveBeenCalledTimes(1);
    const body = (await res.json()) as {
      ok: boolean;
      clipId: string;
      draft: ScribeDraft;
      wipedAt: string;
    };
    expect(body.ok).toBe(true);
    expect(body.draft.provider).toBe('station-resolved');
    expect(body.draft.rx.medications[0]?.brand).toBe('Dolo 650');
    expect(seenAudio).not.toBeNull();
    expect(Array.from(seenAudio ?? [])).toEqual([0, 0, 0, 0]);
    expect(store.clips.get(body.clipId)?.status).toBe('wiped');
    expect(store.audit).toHaveLength(1);
    expect(store.audit[0]?.action).toBe('quick_dictate.audio_wiped');
  });

  it('falls back to createScribeProvider(env) when resolveAiProvider is absent', async () => {
    const { app, store } = makeHarness({ useDefaultProvider: true });

    const okRes = await app.request(
      `/api/d/quick-dictate/encounters/${ENCOUNTER_A}/dictate?durationMs=3000`,
      {
        method: 'POST',
        headers: { 'content-type': 'audio/ogg' },
        body: new Uint8Array([1, 2, 3, 4]),
      },
      { AI_MODE: 'mock' },
    );
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as { draft: ScribeDraft; clipId: string };
    expect(okBody.draft.provider).toBe('mock');
    expect(store.clips.get(okBody.clipId)?.status).toBe('wiped');

    // Missing vertex_mumbai config in env falls back cleanly to 503 extraction_unavailable + wipe.
    const failRes = await app.request(
      `/api/d/quick-dictate/encounters/${ENCOUNTER_A}/dictate?durationMs=3000`,
      {
        method: 'POST',
        headers: { 'content-type': 'audio/ogg' },
        body: new Uint8Array([5, 6, 7]),
      },
      { AI_MODE: 'vertex_mumbai' },
    );
    expect(failRes.status).toBe(503);
    const failBody = (await failRes.json()) as { error: string; wiped: boolean; clipId: string };
    expect(failBody.error).toBe('extraction_unavailable');
    expect(failBody.wiped).toBe(true);
    expect(store.clips.get(failBody.clipId)?.status).toBe('failed');
    expect(store.clips.get(failBody.clipId)?.wipedAt).toBeTruthy();
    expect(store.audit).toHaveLength(2);
  });

  it('maps IntegrationModeError, IntegrationConfigError, and AiError residency/egress/config from resolveAiProvider to 503 while recording wipe audit', async () => {
    const registry = new IntegrationRegistry({ ttlMs: 60_000 });
    await registry.getSnapshot(() =>
      Promise.resolve({
        data_mode: 'real',
        settings_version: 1,
        configs: [
          {
            kind: 'ai',
            provider_id: 'gemini_dev',
            enabled: true,
            settings: { modelId: 'gemini-2.5-flash' },
            secret_enc: null,
            version: 1,
          },
        ],
      }),
    );

    const errors: (() => Promise<DockAiProvider>)[] = [
      async () =>
        (
          await registry.resolveAiProvider(
            {},
            await registry.getSnapshot(() => Promise.reject(new Error('cached'))),
          )
        ).provider,
      () => Promise.reject(new IntegrationModeError('synthetic provider refused in real mode')),
      () => Promise.reject(new IntegrationConfigError('unknown AI provider')),
      () => Promise.reject(new AiError('residency', 'non-India region refused')),
      () => Promise.reject(new AiError('egress', 'egress host blocked')),
      () => Promise.reject(new AiError('config', 'missing VERTEX_MODEL_ID')),
    ];

    for (const resolver of errors) {
      const { app, store } = makeHarness({
        useDefaultProvider: true,
        resolveAiProvider: resolver,
      });
      const res = await app.request(
        `/api/d/quick-dictate/encounters/${ENCOUNTER_A}/dictate?durationMs=2500`,
        {
          method: 'POST',
          headers: { 'content-type': 'audio/webm' },
          body: new Uint8Array([10, 20, 30]),
        },
      );
      expect(res.status).toBe(503);
      const body = (await res.json()) as {
        error: string;
        wiped: boolean;
        clipId: string;
        wipedAt: string;
      };
      expect(body.error).toBe('extraction_unavailable');
      expect(body.wiped).toBe(true);
      expect(body.wipedAt).toBeTruthy();
      expect(store.clips.get(body.clipId)?.status).toBe('failed');
      expect(store.clips.get(body.clipId)?.wipedAt).toBe(body.wipedAt);
      expect(store.audit).toHaveLength(1);
      expect(store.audit[0]?.action).toBe('quick_dictate.audio_wiped');
      expect(store.audit[0]?.metadata.bytes).toBe(3);
    }
  });
});

describe('voice consent and role on /dictate (T-065)', () => {
  const dictate = (app: Hono<DockEnv>, encounterId = ENCOUNTER_A) =>
    app.request(`/api/d/quick-dictate/encounters/${encounterId}/dictate?durationMs=3000`, {
      method: 'POST',
      headers: { 'content-type': 'audio/webm' },
      body: new Uint8Array([1, 2, 3, 4]),
    });
  const spyProvider = () => {
    const mock = new MockProvider({ transcript: DICTATED_TRANSCRIPT, draft: DICTATED_RAW_DRAFT });
    const transcribe = vi.fn<ScribeProvider['transcribe']>((a, m) => mock.transcribe(a, m));
    const provider: ScribeProvider = {
      id: 'mock',
      network: false,
      transcribe,
      extract: (t, o) => mock.extract(t, o),
    };
    return { provider, transcribe };
  };

  it.each([
    ['consent was never recorded', { consent: null }, 'consent_required'],
    ['consent was withdrawn', { consent: false }, 'consent_required'],
    ['a receptionist sends it', { role: 'receptionist' }, 'role_not_allowed'],
    ['a nurse sends it', { role: 'nurse' }, 'role_not_allowed'],
  ] as const)('refuses the clip when %s, and the AI never sees it', async (_n, opts, error) => {
    const { provider, transcribe } = spyProvider();
    const { app, store } = makeHarness({ ...opts, provider });
    const res = await dictate(app);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error });
    expect(transcribe).not.toHaveBeenCalled();
    expect(store.clips.size).toBe(0);
  });

  it('reads consent for every clip: a withdrawal stops the next one', async () => {
    const { provider, transcribe } = spyProvider();
    const { app, store } = makeHarness({ provider, role: 'owner' });
    expect((await dictate(app)).status).toBe(200);
    store.consents.set(`${CLINIC_A}/${PATIENT_A}`, { granted: false, noticeVersion: '2026-12-v1' });
    expect((await dictate(app)).status).toBe(403);
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(store.clips.size).toBe(1);
  });

  it("refuses another clinic's encounter and an unknown one with the same answer", async () => {
    const { app, store } = makeHarness();
    const foreign = '00000000-0000-4000-8000-0000000020b1';
    const clinicB = '00000000-0000-4000-8000-0000000000b1';
    store.addEncounter({ clinicId: clinicB, encounterId: foreign, patientId: PATIENT_A });
    store.consents.set(`${clinicB}/${PATIENT_A}`, { granted: true, noticeVersion: '2026-12-v1' });
    for (const enc of [foreign, '00000000-0000-4000-8000-0000000020ff']) {
      const res = await dictate(app, enc);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'encounter_not_found' });
    }
    expect(store.clips.size).toBe(0);
  });

  it('repeat-last carries no voice, so it works without consent and for any role', async () => {
    const { app, store } = makeHarness({ consent: null, role: 'nurse' });
    store.addPrescription({
      id: PRIOR_RX_ID,
      clinicId: CLINIC_A,
      patientId: PATIENT_A,
      encounterId: PRIOR_ENCOUNTER_A,
      status: 'approved',
      rx: APPROVED_PRIOR_RX,
      approvedAt: '2026-12-10T10:00:00.000Z',
    });
    const res = await app.request(`/api/d/quick-dictate/encounters/${ENCOUNTER_A}/repeat-last`, {
      method: 'POST',
    });
    expect(res.status).toBe(200);
  });
});

describe('mergeDictatedDraft', () => {
  it('merges dictated meds, complaints, and advice without wiping manual doctor edits', () => {
    const manualDraft: RxDraft = {
      chief_complaints: [{ text: 'Body ache', source_quote: null, confidence: null }],
      diagnosis: [
        { text: 'Viral fever', certainty: 'provisional', source_quote: null, confidence: null },
      ],
      investigations: [{ name: 'CBC', source_quote: null }],
      advice: [{ text: 'Rest for 2 days', source_quote: null }],
      prior_meds_mentioned_not_prescribed: [],
      follow_up: { after_days: 5, condition: 'if fever persists', source_quote: null },
      audio_quality: null,
      medications: [
        {
          // Doctor manually set frequency TDS and empty duration (null).
          brand: 'Dolo 650',
          generic_salt: 'Paracetamol 650 mg',
          dose: '1 tablet',
          frequency: 'TDS',
          duration: null,
          route: 'oral',
          instructions: 'after meals (manual edit)',
          source_quote: null,
          confidence: null,
        },
      ],
    };

    const incoming: ScribeDraft = {
      version: 1,
      rx: {
        ...DICTATED_RAW_DRAFT,
        medications: [
          ...DICTATED_RAW_DRAFT.medications,
          {
            brand: 'Pan 40',
            generic_salt: 'Pantoprazole 40 mg',
            dose: '1 tablet',
            frequency: 'OD',
            duration: { value: 5, unit: 'days' },
            route: 'oral',
            instructions: 'before breakfast',
            source_quote: 'Pan 40 subah khali pet 5 din',
            confidence: 0.92,
          },
        ],
      },
      review: [
        {
          status: 'GREEN',
          flags: [],
          grounding: { overlap: 1, speaker: 'doctor' },
          needs_doctor_input: [],
          removed: [],
          match: null,
          candidates: [],
        },
        {
          status: 'GREEN',
          flags: [],
          grounding: { overlap: 1, speaker: 'doctor' },
          needs_doctor_input: [],
          removed: [],
          match: null,
          candidates: [],
        },
      ],
      alerts: [],
      moved_to_prior_meds: 0,
      approvable_as_is: true,
      provider: 'mock',
    };

    const merged = mergeDictatedDraft(manualDraft, incoming);

    // Existing manual complaints/diagnosis/investigations/advice/follow-up preserved + new dictated appended.
    expect(merged.chief_complaints.map((c) => c.text)).toEqual(['Body ache', 'Fever for 2 days']);
    expect(merged.diagnosis.map((d) => d.text)).toEqual(['Viral fever']);
    expect(merged.investigations.map((i) => i.name)).toEqual(['CBC']);
    expect(merged.advice.map((a) => a.text)).toEqual(['Rest for 2 days', 'Increase fluid intake']);
    expect(merged.follow_up?.after_days).toBe(5);
    expect(merged.follow_up?.condition).toBe('if fever persists');

    // Manual edit on Dolo 650 (`TDS`, `after meals (manual edit)`) preserved; null `duration` filled in; Pan 40 appended.
    expect(merged.medications).toHaveLength(2);
    expect(merged.medications[0]?.frequency).toBe('TDS');
    expect(merged.medications[0]?.instructions).toBe('after meals (manual edit)');
    expect(merged.medications[0]?.duration).toEqual({ value: 3, unit: 'days' });
    expect(merged.medications[1]?.brand).toBe('Pan 40');
  });
});

describe('Repeat Last Rx (POST /api/d/quick-dictate/encounters/:id/repeat-last & buildRepeatLastDraft)', () => {
  it('copies meds, diagnosis, advice, tests with source_quote=null, needs_confirm indexes, and never auto-approves', async () => {
    const { app, store } = makeHarness({ enabled: ['quick-dictate'] });
    store.addPrescription({
      id: PRIOR_RX_ID,
      clinicId: CLINIC_A,
      patientId: PATIENT_A,
      encounterId: PRIOR_ENCOUNTER_A,
      status: 'approved',
      rx: APPROVED_PRIOR_RX,
      approvedAt: '2026-12-10T10:00:00.000Z',
    });

    const res = await app.request(`/api/d/quick-dictate/encounters/${ENCOUNTER_A}/repeat-last`, {
      method: 'POST',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      status: string;
      auto_approved: boolean;
      source_prescription_id: string;
      needs_confirm: number[];
      medication_confirmations: { index: number; needs_confirm: boolean }[];
      draft: RxDraft;
    };

    expect(body.ok).toBe(true);
    expect(body.status).toBe('draft');
    expect(body.auto_approved).toBe(false);
    expect(body.source_prescription_id).toBe(PRIOR_RX_ID);
    expect(body.needs_confirm).toEqual([0, 1]);
    expect(body.medication_confirmations).toEqual([
      { index: 0, needs_confirm: true },
      { index: 1, needs_confirm: true },
    ]);

    // Every copied medication has source_quote cleared to null.
    expect(body.draft.medications).toHaveLength(2);
    expect(body.draft.medications.every((m) => m.source_quote === null)).toBe(true);
    expect(body.draft.medications[0]?.brand).toBe('Telma 40');
    expect(body.draft.diagnosis.map((d) => d.text)).toEqual(['Essential hypertension']);
    expect(body.draft.advice.map((a) => a.text)).toEqual(['Low salt diet']);
    expect(body.draft.investigations.map((i) => i.name)).toEqual(['Serum Creatinine']);

    // Approval stays blocked until every copied dose is tapped to confirm.
    expect(canApproveRepeatedDraft(body.draft, body.needs_confirm)).toBe(false);
    const afterFirstTap = confirmRepeatedDose(body.needs_confirm, 0);
    expect(canApproveRepeatedDraft(body.draft, afterFirstTap)).toBe(false);
    const afterSecondTap = confirmRepeatedDose(afterFirstTap, 1);
    expect(afterSecondTap).toEqual([]);
    expect(canApproveRepeatedDraft(body.draft, afterSecondTap)).toBe(true);
  });

  it('returns 404 no_prior_approved_rx when patient has only draft or no prescriptions', async () => {
    const { app, store } = makeHarness({ enabled: ['quick-dictate'] });
    store.addPrescription({
      id: PRIOR_RX_ID,
      clinicId: CLINIC_A,
      patientId: PATIENT_A,
      encounterId: PRIOR_ENCOUNTER_A,
      status: 'draft',
      rx: APPROVED_PRIOR_RX,
      approvedAt: null,
    });

    const res = await app.request(`/api/d/quick-dictate/encounters/${ENCOUNTER_A}/repeat-last`, {
      method: 'POST',
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'no_prior_approved_rx' });
  });

  it('pure buildRepeatLastDraft does not mutate source Rx and never sets auto_approved', () => {
    const result = buildRepeatLastDraft(APPROVED_PRIOR_RX, PRIOR_RX_ID);
    expect(result.auto_approved).toBe(false);
    expect(result.status).toBe('draft');
    expect(result.needs_confirm).toEqual([0, 1]);
    expect(APPROVED_PRIOR_RX.medications[0]?.source_quote).toBe(
      'Telma 40 roz subah ek goli 30 din',
    );
    expect(result.draft.medications[0]?.source_quote).toBeNull();
  });
});
