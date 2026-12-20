import type { RxDraft, RxDraftDrug } from '@clinic-os/schemas';
import {
  approvalBlockers,
  runConsultSafety,
  type MasterDrug,
  type MedReview,
  type ScribeDraft,
} from '@clinic-os/scribe';
import { expect, test, type Page, type Route } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/*
 * T-022 consult workspace a2. The API is mocked with page.route, but the mock re-runs the real
 * deterministic safety checks and approval gate from @clinic-os/scribe (the same code apps/api
 * uses), so the browser is tested against real alerts. Synthetic patients and drugs only.
 */

const SHOTS = join(process.cwd(), '.collab', 'reports', 'T-022');
mkdirSync(SHOTS, { recursive: true });

const ENC = '00000000-0000-4000-8000-00000000c0a1';
const ENC2 = '00000000-0000-4000-8000-00000000c0a2';
const ENC3 = '00000000-0000-4000-8000-00000000c0a3';

const DRUGS: Record<string, MasterDrug> = {
  'Dolo 650': {
    id: '00000000-0000-4000-8000-0000000d0001',
    brand: 'Dolo 650',
    genericSalt: 'Paracetamol 650 mg',
    strength: '650 mg',
    form: 'tablet',
    schedule: null,
    ingredients: [{ salt: 'paracetamol', strength_mg: 650 }],
    drugClasses: [],
  },
  'Azee 500': {
    id: '00000000-0000-4000-8000-0000000d0002',
    brand: 'Azee 500',
    genericSalt: 'Azithromycin 500 mg',
    strength: '500 mg',
    form: 'tablet',
    schedule: 'H',
    ingredients: [{ salt: 'azithromycin', strength_mg: 500 }],
    drugClasses: ['macrolides'],
  },
  'Montair LC': {
    id: '00000000-0000-4000-8000-0000000d0003',
    brand: 'Montair LC',
    genericSalt: 'Montelukast 10 mg + Levocetirizine 5 mg',
    strength: null,
    form: 'tablet',
    schedule: null,
    ingredients: [
      { salt: 'montelukast', strength_mg: 10 },
      { salt: 'levocetirizine', strength_mg: 5 },
    ],
    drugClasses: [],
  },
  'Mox 500': {
    id: '00000000-0000-4000-8000-0000000d0004',
    brand: 'Mox 500',
    genericSalt: 'Amoxicillin 500 mg',
    strength: '500 mg',
    form: 'capsule',
    schedule: 'H',
    ingredients: [{ salt: 'amoxicillin', strength_mg: 500 }],
    drugClasses: ['penicillins'],
  },
};
function D(name: string): MasterDrug {
  const d = DRUGS[name];
  if (!d) throw new Error(`no drug ${name}`);
  return d;
}
const byId = new Map(Object.values(DRUGS).map((d) => [d.id, d]));
const RULES = { max_daily_mg: { paracetamol: 4000 }, allergy_map: { penicillin: ['penicillins'] } };
const PATIENT_SAFETY = { age_years: 48, weight_kg: 72, allergies: ['Penicillin'] };

const med = (over: Partial<RxDraftDrug>): RxDraftDrug => ({
  brand: null,
  generic_salt: null,
  dose: null,
  frequency: null,
  duration: null,
  route: 'oral',
  instructions: null,
  source_quote: null,
  confidence: null,
  ...over,
});

const cand = (d: MasterDrug, score: number, band: 'GREEN' | 'AMBER' | 'RED') => ({
  drug_id: d.id,
  brand: d.brand,
  generic_salt: d.genericSalt,
  score,
  band,
});

const review = (over: Partial<MedReview>): MedReview => ({
  status: 'GREEN',
  flags: [],
  grounding: { overlap: 1, speaker: 'doctor' },
  needs_doctor_input: [],
  removed: [],
  match: null,
  candidates: [],
  ...over,
});

// A synthetic scribe draft: verified, fuzzy (AMBER), null dose, allergy, and one ungrounded row.
const AI_RX: RxDraft = {
  chief_complaints: [
    {
      text: 'Fever, dry cough x 3 days',
      source_quote: 'teen din se bukhar aur sukhi khansi',
      confidence: 0.9,
    },
  ],
  diagnosis: [
    {
      text: 'Acute viral fever',
      certainty: 'provisional',
      source_quote: 'viral fever lag raha hai',
      confidence: 0.9,
    },
  ],
  investigations: [
    { name: 'CBC if fever > 5 days', source_quote: 'paanch din se zyada ho to CBC' },
  ],
  advice: [
    { text: 'Steam inhalation', source_quote: 'steam lijiye' },
    { text: 'stay hydrated', source_quote: 'paani khoob piyo' },
  ],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: { after_days: 3, condition: null, source_quote: 'teen din baad dikhana' },
  audio_quality: 'ok',
  medications: [
    med({
      brand: 'Dolo 650',
      generic_salt: 'Paracetamol 650 mg',
      dose: '1 tablet',
      frequency: '1-1-1',
      duration: { value: 5, unit: 'days' },
      instructions: 'after food',
      source_quote: 'Dolo 650 teen baar khane ke baad paanch din',
    }),
    med({
      brand: 'Azee 500',
      generic_salt: 'Azithromycin 500 mg',
      dose: '1 tablet',
      frequency: '1-0-0',
      duration: { value: 3, unit: 'days' },
      instructions: 'after food',
      source_quote: 'Aziee 500 roz ek teen din',
    }),
    med({
      brand: 'Montair LC',
      generic_salt: 'Montelukast 10 mg + Levocetirizine 5 mg',
      dose: null,
      frequency: '0-0-1',
      duration: { value: 5, unit: 'days' },
      instructions: 'after food',
      source_quote: 'Montair LC raat ko paanch din',
    }),
    med({
      brand: 'Mox 500',
      generic_salt: 'Amoxicillin 500 mg',
      dose: '1 capsule',
      frequency: '1-0-1',
      duration: { value: 5, unit: 'days' },
      instructions: 'after food',
      source_quote: 'Mox 500 subah shaam paanch din',
    }),
    med({
      brand: 'Benadryl syrup',
      generic_salt: 'Diphenhydramine',
      dose: '5 ml',
      frequency: '1-1-1',
      duration: { value: 3, unit: 'days' },
      source_quote: 'cough syrup bhi de dena',
    }),
  ],
};
const AI_DRAFT: ScribeDraft = {
  version: 1,
  rx: AI_RX,
  review: [
    review({
      match: cand(D('Dolo 650'), 0.97, 'GREEN'),
      candidates: [cand(D('Dolo 650'), 0.97, 'GREEN')],
    }),
    review({
      status: 'AMBER',
      flags: ['LOW_MATCH'],
      candidates: [
        cand(D('Azee 500'), 0.8, 'AMBER'),
        {
          drug_id: '00000000-0000-4000-8000-0000000d0099',
          brand: 'Azax 500',
          generic_salt: 'Azithromycin 500 mg',
          score: 0.74,
          band: 'AMBER',
        },
      ],
    }),
    review({
      status: 'RED',
      flags: ['NEEDS_INPUT'],
      needs_doctor_input: ['dose'],
      match: cand(D('Montair LC'), 0.95, 'GREEN'),
      candidates: [cand(D('Montair LC'), 0.95, 'GREEN')],
    }),
    review({
      status: 'RED',
      flags: ['SAFETY_BLOCK'],
      match: cand(D('Mox 500'), 0.96, 'GREEN'),
      candidates: [cand(D('Mox 500'), 0.96, 'GREEN')],
    }),
    review({
      status: 'RED',
      flags: ['UNGROUNDED', 'NOT_IN_MASTER'],
      grounding: { overlap: 0.3, speaker: 'doctor' },
    }),
  ],
  alerts: [{ code: 'ALLERGY', severity: 'block', indexes: [3], allergen: 'penicillin' }],
  moved_to_prior_meds: 0,
  approvable_as_is: false,
  provider: 'mock',
};

const now = Date.now();
const QUEUE = [
  {
    encounter_id: ENC,
    token_number: 7,
    status: 'in_consult',
    created_at: new Date(now - 4 * 60000).toISOString(),
    full_name: 'Ramesh Verma',
    age_years: 48,
    sex: 'male',
  },
  {
    encounter_id: ENC2,
    token_number: 8,
    status: 'waiting',
    created_at: new Date(now - 12 * 60000).toISOString(),
    full_name: 'Sunita Deshmukh',
    age_years: 58,
    sex: 'female',
  },
  {
    encounter_id: ENC3,
    token_number: 9,
    status: 'waiting',
    created_at: new Date(now - 18 * 60000).toISOString(),
    full_name: 'Kabir Joshi',
    age_years: 8,
    sex: 'male',
  },
];

function view(id: string, opts: { ai: boolean; scribe?: 'ambient' | 'dictation_or_manual' }) {
  return {
    ok: true,
    encounter: {
      id,
      token_number: 7,
      status: 'in_consult',
      vitals: { bp: '140/90', temp_f: 100.2 },
      created_at: new Date(now).toISOString(),
    },
    patient: {
      id: '00000000-0000-4000-8000-00000000p0a1',
      full_name: 'Ramesh Verma',
      age_years: 48,
      sex: 'male',
      weight_kg: 72,
      allergies: [{ substance: 'Penicillin', reaction: 'Rash', severity: 'severe' }],
    },
    prescription: opts.ai
      ? {
          id: '00000000-0000-4000-8000-00000000r0a1',
          version: 1,
          status: 'draft',
          structured_rx: AI_RX,
          approved_at: null,
        }
      : null,
    ai_draft: opts.ai ? AI_DRAFT : null,
    clinic: { name: 'Arogya Care Clinic' },
    doctor: {
      full_name: 'Ananya Sharma',
      qualifications: ['MBBS', 'MD'],
      registration_number: '2018/04/1942',
      council: 'MMC',
      specialty: 'General Medicine',
    },
    scribe: { mode: opts.scribe ?? 'dictation_or_manual' },
  };
}

interface Body {
  rx: RxDraft;
  drug_ids: (string | null)[];
  overrides?: Record<string, string>;
}

function check(body: Body) {
  const drugs = body.rx.medications.map((m, i) => {
    const id = body.drug_ids[i];
    return (id ? byId.get(id) : undefined) ?? (m.brand ? DRUGS[m.brand] : undefined) ?? null;
  });
  const alerts = runConsultSafety({ rx: body.rx, drugs, patient: PATIENT_SAFETY, rules: RULES });
  const blockers = approvalBlockers({
    rx: body.rx,
    alerts,
    overrides: (body.overrides ?? {}) as Record<string, 'tolerated_before'>,
  });
  return { alerts, blockers };
}

async function mockApi(
  page: Page,
  opts: { ai: boolean; scribe?: 'ambient' | 'dictation_or_manual' },
) {
  const approvals: Body[] = [];
  const json = (route: Route, status: number, body: unknown) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/docks', (r) => json(r, 200, { ok: true, enabled: [] }));
  await page.route('**/api/realtime/**', (r) => r.abort());
  await page.route('**/api/consult/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (path === '/api/consult/queue') return json(route, 200, { ok: true, queue: QUEUE });
    if (path === '/api/consult/drugs') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      const drugs = Object.values(DRUGS)
        .filter((d) => d.brand.toLowerCase().includes(q))
        .map((d) => ({
          drug_id: d.id,
          brand: d.brand,
          generic_salt: d.genericSalt,
          strength: d.strength,
          form: d.form,
          score: 0.95,
          band: 'GREEN',
        }));
      return json(route, 200, { ok: true, drugs });
    }
    const m = /^\/api\/consult\/([^/]+)(?:\/(\w+))?$/.exec(path);
    const id = m?.[1] ?? '';
    const action = m?.[2];
    if (!action) return json(route, 200, view(id, opts));
    if (action === 'start') return json(route, 200, { ok: true, status: 'in_consult' });
    const body = req.postDataJSON() as Body;
    if (action === 'check') return json(route, 200, { ok: true, ...check(body), drugs: [] });
    if (action === 'draft')
      return json(route, 200, { ok: true, prescription: { id: 'x', version: 1, status: 'draft' } });
    if (action === 'approve') {
      const out = check(body);
      if (out.blockers.length > 0)
        return json(route, 409, { ok: false, code: 'APPROVAL_BLOCKED', error: 'blocked', ...out });
      approvals.push(body);
      return json(route, 200, {
        ok: true,
        prescription: {
          id: '00000000-0000-4000-8000-00000000r0a1',
          version: 1,
          status: 'approved',
          approved_at: new Date().toISOString(),
        },
      });
    }
    return json(route, 404, { ok: false, code: 'NOT_FOUND', error: 'not found' });
  });
  return { approvals };
}

const approveButton = (page: Page) => page.getByRole('button', { name: 'Approve, Print & Send' });
const status = (page: Page) => page.getByTestId('approve-status');

test.use({ viewport: { width: 1440, height: 1000 } });

test.describe('Consultation workspace a2 (T-022)', () => {
  test('scribe draft: null dose + allergy + ungrounded row block Approve until resolved', async ({
    page,
  }) => {
    const { approvals } = await mockApi(page, { ai: true });
    await page.goto(`/consult/${ENC}`);

    await expect(page.getByRole('heading', { name: 'Ramesh Verma · 48M' })).toBeVisible();
    await expect(page.getByTestId('allergy-pill')).toHaveText('Penicillin');
    await expect(page.getByText('BP 140/90 · 100.2°F · 72kg')).toBeVisible();
    await expect(status(page)).toHaveText(
      '1 missing dose · 1 allergy to review · 1 medicine to keep or remove',
    );
    await expect(approveButton(page)).toBeDisabled();

    // Quiet states: verified row plain, fuzzy row amber, null dose soft red, no recorder with the dock off.
    await expect(page.getByTestId('med-row-0')).toHaveAttribute('data-row-state', 'plain');
    await expect(page.getByTestId('med-row-1')).toHaveAttribute('data-row-state', 'amber');
    await expect(page.getByTestId('cell-dose-2')).toHaveAttribute('data-missing', 'true');
    await expect(page.getByTestId('cell-dose-2')).toContainText('Select dose');
    await expect(page.getByTestId('alert-ALLERGY-3')).toContainText('allergic to penicillin');
    await expect(page.getByRole('button', { name: 'Start Recording' })).toHaveCount(0);
    await expect(page.getByTestId('rx-paper')).toContainText('Dose pending');
    await page.screenshot({ path: join(SHOTS, 'a2-blocked.png'), fullPage: true });

    // Hover on a verified row reveals the one-line source quote.
    await page.getByTestId('cell-drug-0').hover();
    await expect(page.getByRole('tooltip').first()).toContainText('Dolo 650 teen baar');

    // AMBER: pick from the top candidates.
    await page.getByTestId('cell-drug-1').click();
    await page
      .getByRole('dialog', { name: 'Choose medicine' })
      .getByRole('button', { name: /Azee 500/ })
      .click();
    await expect(page.getByTestId('med-row-1')).toHaveAttribute('data-row-state', 'plain');

    // Ungrounded row: explicitly removed.
    await page.getByTestId('unconfirmed-4').getByRole('button', { name: 'Remove' }).click();
    await expect(status(page)).toHaveText('1 missing dose · 1 allergy to review');

    // Null dose: one tap resolves it.
    await page.getByTestId('cell-dose-2').click();
    await page
      .getByRole('dialog', { name: 'Choose dose' })
      .getByRole('button', { name: '1 tablet' })
      .click();
    await expect(status(page)).toHaveText('1 allergy to review');
    await expect(approveButton(page)).toBeDisabled();

    // Allergy (block): needs an override reason.
    await page.getByLabel('Reason to continue').selectOption('tolerated_before');
    await expect(approveButton(page)).toBeEnabled();
    await page.screenshot({ path: join(SHOTS, 'a2-ready.png'), fullPage: true });

    await page.keyboard.press('Control+Enter');
    await expect(status(page)).toHaveText('Approved · version 1');
    await expect(page.getByRole('button', { name: 'Next patient' })).toBeVisible();
    await page.screenshot({ path: join(SHOTS, 'a2-approved.png'), fullPage: true });

    expect(approvals).toHaveLength(1);
    const sent = approvals[0];
    if (!sent) throw new Error('no approval');
    expect(sent.rx.medications).toHaveLength(4);
    expect(
      sent.rx.medications.every((m) => m.dose && m.frequency && m.duration && m.generic_salt),
    ).toBe(true);
    expect(Object.values(sent.overrides ?? {})).toEqual(['tolerated_before']);
  });

  test('dock off: manual entry from the drug list, blocked until every required cell is filled', async ({
    page,
  }) => {
    const { approvals } = await mockApi(page, { ai: false });
    await page.goto(`/consult/${ENC}`);
    await expect(page.getByRole('heading', { name: 'Ramesh Verma · 48M' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Recording' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Quick Dictate' })).toHaveCount(0);

    await page.getByLabel('Complaints').fill('Fever x 2 days');
    await page.getByLabel('Add medicine').fill('Dolo');
    await page.getByRole('option', { name: /Dolo 650/ }).click();
    await expect(status(page)).toHaveText(
      '1 missing dose · 1 missing frequency · 1 missing duration',
    );
    await expect(approveButton(page)).toBeDisabled();

    await page.getByTestId('cell-dose-0').click();
    await page.getByRole('button', { name: '1 tablet' }).click();
    await page.getByTestId('cell-frequency-0').click();
    await page.getByRole('button', { name: '1-0-1' }).click();
    await page.getByTestId('cell-days-0').click();
    await page.getByRole('button', { name: '5d' }).click();
    await expect(approveButton(page)).toBeEnabled();
    await expect(page.getByTestId('rx-paper')).toContainText('1 tablet · 1-0-1 · 5 days');

    // Typed brand that the scribe never heard: Mox 500 → allergy blocks again.
    await page.getByLabel('Add medicine').fill('Mox');
    await page.getByRole('option', { name: /Mox 500/ }).click();
    await expect(page.getByTestId('alert-ALLERGY-1')).toBeVisible();
    await page.getByLabel('Remove Mox 500').click();
    await expect(approveButton(page)).toBeEnabled();
    await approveButton(page).click();
    await expect(status(page)).toHaveText('Approved · version 1');
    expect(approvals[0]?.rx.chief_complaints[0]?.text).toBe('Fever x 2 days');
  });

  test('queue pill lists today’s patients and opens the next one', async ({ page }) => {
    await mockApi(page, { ai: false });
    await page.goto('/consult');
    await expect(page.getByRole('heading', { name: 'Next patient' })).toBeVisible();
    await page.getByRole('button', { name: /Queue \(3\)/ }).click();
    const pop = page.getByRole('dialog', { name: 'Queue' });
    await expect(pop).toContainText('Sunita Deshmukh · 58F');
    await pop.getByRole('button', { name: /Kabir Joshi/ }).click();
    await expect(page).toHaveURL(new RegExp(`/consult/${ENC3}$`));
  });

  test('ambient-scribe dock on and gate open: Start Recording mounts the recorder slot', async ({
    page,
  }) => {
    await mockApi(page, { ai: false, scribe: 'ambient' });
    await page.goto(`/consult/${ENC}?docks=ambient-scribe`);
    await page.getByRole('button', { name: 'Start Recording' }).click();
    await expect(page.locator('[data-slot="consult.capture"]')).toBeVisible();
  });

  test('ambient-scribe dock on but scribe gate closed: no recording control', async ({ page }) => {
    await mockApi(page, { ai: false, scribe: 'dictation_or_manual' });
    await page.goto(`/consult/${ENC}?docks=ambient-scribe`);
    await expect(page.getByRole('heading', { name: 'Ramesh Verma · 48M' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Recording' })).toHaveCount(0);
  });
});
