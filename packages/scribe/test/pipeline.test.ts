import { describe, expect, it, vi } from 'vitest';
import type { RxDraft, RxDraftDrug } from '@clinic-os/schemas';
import { createScribeProvider } from '@clinic-os/station/ai';
import {
  createListMatcher,
  extractEncounter,
  postProcess,
  ScribeDraftSchema,
  type MasterDrug,
} from '../src/index';

// Synthetic consultations and a synthetic drug master (test fixtures, not clinical guidance).

const drug = (
  brand: string,
  salt: string,
  mg: number | null,
  extra: Partial<MasterDrug> = {},
): MasterDrug => ({
  id: `00000000-0000-4000-8000-${String(brand.length).padStart(12, '0')}`,
  brand,
  genericSalt: salt,
  strength: mg === null ? null : `${mg} mg`,
  form: 'tablet',
  schedule: null,
  ingredients: [{ salt, strength_mg: mg }],
  drugClasses: [],
  ...extra,
});

const MASTER = createListMatcher([
  drug('Dolo 650', 'paracetamol', 650),
  drug('Augmentin 625 Duo', 'amoxicillin', 500, {
    ingredients: [
      { salt: 'amoxicillin', strength_mg: 500 },
      { salt: 'clavulanic acid', strength_mg: 125 },
    ],
    drugClasses: ['penicillin'],
    schedule: 'H',
  }),
  drug('Glycomet 500', 'metformin', 500),
  drug('Glycomet 850', 'metformin', 850),
  drug('Combiflam', 'ibuprofen', 400, {
    ingredients: [
      { salt: 'ibuprofen', strength_mg: 400 },
      { salt: 'paracetamol', strength_mg: 325 },
    ],
  }),
]);

const row = (over: Partial<RxDraftDrug>): RxDraftDrug => ({
  brand: null,
  generic_salt: null,
  dose: null,
  frequency: null,
  duration: null,
  route: null,
  instructions: null,
  source_quote: null,
  confidence: null,
  ...over,
});

const draftOf = (medications: RxDraftDrug[], extra: Partial<RxDraft> = {}): RxDraft => ({
  chief_complaints: [],
  diagnosis: [],
  investigations: [],
  advice: [],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: null,
  audio_quality: 'ok',
  medications,
  ...extra,
});

const TRANSCRIPT = [
  'PATIENT: Kal raat Crocin liya tha, bukhar nahi utra.',
  'RELATIVE: Doctor sahab, Combiflam de dijiye.',
  'DOCTOR: Dolo 650 ek goli din mein teen baar, paanch din.',
  'DOCTOR: Glycomet bhi de do.',
].join('\n');

describe('postProcess (deterministic steps after the model)', () => {
  it('keeps a grounded, fully spoken doctor order GREEN and fills the salt from the master', async () => {
    const out = await postProcess({
      draft: draftOf([
        row({
          brand: 'Dolo 650',
          dose: '1 tablet',
          frequency: 'TDS',
          duration: { value: 5, unit: 'days' },
          source_quote: 'Dolo 650 ek goli din mein teen baar, paanch din.',
        }),
      ]),
      transcript: TRANSCRIPT,
      matcher: MASTER,
      providerId: 'mock',
    });
    expect(ScribeDraftSchema.parse(out)).toEqual(out);
    expect(out.rx.medications[0]).toMatchObject({
      brand: 'Dolo 650',
      generic_salt: 'paracetamol',
      dose: '1 tablet',
    });
    expect(out.review[0]).toMatchObject({
      status: 'GREEN',
      flags: [],
      needs_doctor_input: [],
      removed: [],
    });
    expect(out.review[0]?.match?.brand).toBe('Dolo 650');
    expect(out.approvable_as_is).toBe(true);
  });

  it('PLANTED invented dose: "Glycomet bhi de do" with a model-filled 500 mg, 1 tablet, BD, 30 days → all null, RED', async () => {
    const out = await postProcess({
      draft: draftOf([
        row({
          brand: 'Glycomet 500',
          dose: '1 tablet',
          frequency: 'BD',
          duration: { value: 30, unit: 'days' },
          source_quote: 'Glycomet bhi de do',
        }),
      ]),
      transcript: TRANSCRIPT,
      matcher: MASTER,
      providerId: 'mock',
    });
    const med = out.rx.medications[0];
    expect(med).toMatchObject({
      brand: 'Glycomet',
      dose: null,
      frequency: null,
      duration: null,
      generic_salt: null,
    });
    expect(out.review[0]?.status).toBe('RED');
    expect(out.review[0]?.removed).toEqual(['strength', 'dose', 'frequency', 'duration']);
    expect(out.review[0]?.needs_doctor_input).toEqual([
      'drug',
      'strength',
      'dose',
      'frequency',
      'duration',
    ]);
    expect(out.review[0]?.candidates.map((c) => c.brand)).toEqual(['Glycomet 500', 'Glycomet 850']);
    expect(out.approvable_as_is).toBe(false);
  });

  it("speaker gate: a relative's or patient's medicine goes to prior meds, never medications", async () => {
    const out = await postProcess({
      draft: draftOf(
        [
          row({
            brand: 'Combiflam',
            dose: '1 tablet',
            source_quote: 'Doctor sahab, Combiflam de dijiye',
          }),
          row({ brand: 'Crocin', source_quote: 'Kal raat Crocin liya tha' }),
        ],
        {
          prior_meds_mentioned_not_prescribed: [
            { name: 'Crocin', source_quote: 'Kal raat Crocin liya tha' },
          ],
        },
      ),
      transcript: TRANSCRIPT,
      matcher: MASTER,
      providerId: 'mock',
    });
    expect(out.rx.medications).toEqual([]);
    expect(out.moved_to_prior_meds).toBe(2);
    expect(out.rx.prior_meds_mentioned_not_prescribed.map((p) => p.name)).toEqual([
      'Crocin',
      'Combiflam',
    ]);
  });

  it('an ungrounded quote is RED UNGROUNDED with every number removed and no auto-selected drug', async () => {
    const out = await postProcess({
      draft: draftOf([
        row({
          brand: 'Dolo 650',
          dose: '1 tablet',
          frequency: 'TDS',
          source_quote: 'Dolo subah shaam teen hafte tak lena hai',
        }),
      ]),
      transcript: TRANSCRIPT,
      matcher: MASTER,
      providerId: 'mock',
    });
    expect(out.review[0]?.flags).toContain('UNGROUNDED');
    expect(out.review[0]?.status).toBe('RED');
    expect(out.review[0]?.match).toBeNull();
    expect(out.rx.medications[0]).toMatchObject({ dose: null, frequency: null });
  });

  it('a model-filled generic_salt is discarded (D-007); only the master fills it', async () => {
    const out = await postProcess({
      draft: draftOf([
        row({
          brand: 'Unknownol',
          generic_salt: 'made-up salt',
          source_quote: 'Glycomet bhi de do',
        }),
      ]),
      transcript: TRANSCRIPT,
      matcher: MASTER,
      providerId: 'mock',
    });
    expect(out.rx.medications[0]?.generic_salt).toBeNull();
  });

  it('nulls "500 mg BD" put into instructions when dose is null', async () => {
    const out = await postProcess({
      draft: draftOf([
        row({
          brand: 'Glycomet',
          dose: null,
          instructions: '500 mg BD',
          source_quote: 'Glycomet bhi de do',
        }),
      ]),
      transcript: TRANSCRIPT,
      matcher: MASTER,
      providerId: 'mock',
    });
    expect(out.rx.medications[0]?.dose).toBeNull();
    expect(out.rx.medications[0]?.instructions).toBeNull();
    expect(out.review[0]?.removed).toContain('instructions');
  });

  it('drops ungrounded chief_complaints, diagnosis and advice (and non-doctor diagnosis/advice)', async () => {
    const transcript = [
      'PATIENT: Teen din se bukhar hai aur khansi bhi.',
      'DOCTOR: Viral fever lag raha hai. Paani zyada peena.',
    ].join('\n');
    const out = await postProcess({
      draft: draftOf([], {
        chief_complaints: [
          { text: 'Fever for 3 days', source_quote: 'Teen din se bukhar hai', confidence: 0.9 },
          { text: 'Chest pain', source_quote: 'Seene mein tez dard hai', confidence: 0.9 },
        ],
        diagnosis: [
          {
            text: 'Viral fever',
            certainty: 'provisional',
            source_quote: 'Viral fever lag raha hai',
            confidence: 0.8,
          },
          {
            text: 'Pneumonia',
            certainty: 'provisional',
            source_quote: 'Bacterial pneumonia confirmed',
            confidence: 0.4,
          },
          {
            text: 'Self-diagnosed cough',
            certainty: null,
            source_quote: 'khansi bhi',
            confidence: 0.5,
          },
        ],
        advice: [
          { text: 'Drink plenty of water', source_quote: 'Paani zyada peena' },
          { text: 'Avoid cold drinks', source_quote: 'Thanda paani mat peena' },
          { text: 'Patient quote', source_quote: 'Teen din se bukhar hai' },
        ],
      }),
      transcript,
      matcher: MASTER,
      providerId: 'mock',
    });
    expect(out.rx.chief_complaints.map((c) => c.text)).toEqual(['Fever for 3 days']);
    expect(out.rx.diagnosis.map((d) => d.text)).toEqual(['Viral fever']);
    expect(out.rx.advice.map((a) => a.text)).toEqual(['Drink plenty of water']);
  });

  it('step 4: safety alerts are attached (allergy blocks; duplicate salt warns) with medication indexes', async () => {
    const transcript =
      'DOCTOR: Augmentin 625 Duo ek goli din mein do baar, paanch din. Dolo 650 ek goli, Combiflam ek goli.';
    const out = await postProcess({
      draft: draftOf([
        row({
          brand: 'Augmentin 625 Duo',
          dose: '1 tablet',
          frequency: 'BD',
          duration: { value: 5, unit: 'days' },
          source_quote: 'Augmentin 625 Duo ek goli din mein do baar, paanch din',
        }),
        row({ brand: 'Dolo 650', dose: '1 tablet', source_quote: 'Dolo 650 ek goli' }),
        row({ brand: 'Combiflam', dose: '1 tablet', source_quote: 'Combiflam ek goli' }),
      ]),
      transcript,
      matcher: MASTER,
      patient: { age_years: 34, weight_kg: null, allergies: ['penicillin'] },
      rules: { max_daily_mg: {}, allergy_map: {} },
      providerId: 'mock',
    });
    const allergy = out.alerts.find((a) => a.code === 'ALLERGY');
    expect(allergy).toMatchObject({ severity: 'block', indexes: [0] });
    const dup = out.alerts.find((a) => a.code === 'DUPLICATE_SALT');
    expect(dup).toMatchObject({ severity: 'warn', indexes: [1, 2], salt: 'paracetamol' });
    expect(out.review[0]?.flags).toContain('SAFETY_BLOCK');
    expect(out.review[0]?.status).toBe('RED');
    expect(out.review[1]?.flags).toContain('SAFETY_WARN');
    expect(out.approvable_as_is).toBe(false);
  });

  it('step 4: the day is added up from a dose in mg, in figures or in number words (T-125)', async () => {
    const codes = async (dose: string, frequency: string, said: string) => {
      const out = await postProcess({
        draft: draftOf([
          row({ brand: 'Glycomet 500', dose, frequency, source_quote: `Glycomet 500 ${said}` }),
        ]),
        transcript: `DOCTOR: Glycomet 500 ${said}.`,
        matcher: MASTER,
        rules: { max_daily_mg: { metformin: 2000 }, allergy_map: {} },
        providerId: 'mock',
      });
      expect(out.rx.medications[0]?.dose).not.toBeNull();
      return out.alerts.filter((a) => a.severity === 'block').map((a) => a.code);
    };
    // Never 500 tablets of 500 mg.
    expect(await codes('500 mg', 'BD', '500 mg din mein do baar')).toEqual([]);
    expect(await codes('500mg', 'BD', '500mg din mein do baar')).toEqual([]);
    expect(await codes('one tablet', 'BD', 'one tablet din mein do baar')).toEqual([]);
    expect(await codes('do goli', 'TDS', 'do goli din mein teen baar')).toEqual(['MAX_DAILY_DOSE']);
    expect(await codes('1500 mg', 'BD', '1500 mg din mein do baar')).toEqual(['MAX_DAILY_DOSE']);
  });
});

describe('extractEncounter (end-to-end through the T-019 provider factory)', () => {
  it('runs audio → draft in one step → post-process with the mock provider, and logs nothing', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) =>
      vi.spyOn(console, k).mockImplementation(() => undefined),
    );
    const provider = createScribeProvider({ AI_MODE: 'mock' });
    const out = await extractEncounter({
      provider,
      oneStep: true,
      source: { kind: 'audio', bytes: new Uint8Array([1, 2, 3]), mimeType: 'audio/webm' },
      matcher: MASTER,
      formulary: ['Dolo 650'],
    });
    expect(out.provider).toBe('mock');
    expect(out.rx.medications[0]).toMatchObject({
      brand: 'Dolo 650',
      dose: '1 tablet',
      frequency: 'TDS',
      generic_salt: 'paracetamol',
    });
    expect(out.review[0]).toMatchObject({ status: 'AMBER', flags: ['QUOTE_UNCHECKED'] });
    expect(out.approvable_as_is).toBe(false);
    for (const s of spies) {
      expect(s).not.toHaveBeenCalled();
      s.mockRestore();
    }
  });

  it('accepts a transcript directly (evals, quick dictation text)', async () => {
    const provider = createScribeProvider(
      { AI_MODE: 'mock' },
      {
        mock: {
          draft: draftOf([
            row({ brand: 'Glycomet 500', dose: '1 tablet', source_quote: 'Glycomet bhi de do' }),
          ]),
        },
      },
    );
    const out = await extractEncounter({
      provider,
      source: { kind: 'transcript', transcript: { text: TRANSCRIPT } },
      matcher: MASTER,
    });
    expect(out.rx.medications[0]?.dose).toBeNull();
  });
});

describe('one-step reading: no transcript, only the words the model says it heard', () => {
  const read = (...rows: Parameters<typeof draftOf>[0]) =>
    postProcess({ draft: draftOf(rows), transcript: null, matcher: MASTER, providerId: 'x' });

  it('keeps what the quote holds, removes what it does not, and never marks a row GREEN', async () => {
    const out = await read(
      row({
        brand: 'Dolo 650',
        dose: '1 tablet',
        frequency: 'TDS',
        duration: { value: 5, unit: 'days' },
        source_quote: 'Dolo 650 ek goli ... din mein teen baar lena hai',
      }),
    );
    expect(out.rx.medications[0]).toMatchObject({
      dose: '1 tablet',
      frequency: 'TDS',
      duration: null,
    });
    expect(out.review[0]?.removed).toEqual(['duration']);
    expect(out.review[0]?.flags).toContain('QUOTE_UNCHECKED');
    expect(out.review[0]?.status).toBe('RED');
    expect(out.approvable_as_is).toBe(false);
  });

  it('a row with no quote loses every value', async () => {
    const out = await read(
      row({ brand: 'Dolo 650', dose: '1 tablet', frequency: 'OD', source_quote: null }),
    );
    expect(out.rx.medications[0]).toMatchObject({ dose: null, frequency: null });
    expect(out.review[0]?.flags).toContain('UNGROUNDED');
  });

  it('one row can not borrow the words of another', async () => {
    const out = await read(
      row({ brand: 'Dolo 650', dose: '1 tablet', source_quote: 'Dolo 650 ek goli' }),
      row({ brand: 'Glycomet 500', dose: '1 tablet', source_quote: 'Glycomet 500 bhi' }),
    );
    expect(out.rx.medications.map((m) => m.dose)).toEqual(['1 tablet', null]);
  });

  it("the patient's own words are not an order", async () => {
    const out = await read(
      row({ brand: 'Dolo 650', source_quote: 'PATIENT: Dolo 650 ek goli li thi' }),
    );
    expect(out.rx.medications).toEqual([]);
    expect(out.moved_to_prior_meds).toBe(1);
  });

  it('a medicine the patient says they take is not an order, without any speaker label', async () => {
    const out = await read(
      row({ brand: 'Glycomet 500', source_quote: 'Glycomet 500 leta hoon' }),
      row({ brand: 'Dolo 650', dose: '1 tablet', source_quote: 'Dolo 650 ek goli lena' }),
      row({ brand: 'Combiflam', source_quote: 'Combiflam jo leti hoon wo continue rakhna' }),
    );
    expect(out.rx.medications.map((m) => m.brand)).toEqual(['Dolo 650', 'Combiflam']);
    expect(out.rx.prior_meds_mentioned_not_prescribed.map((p) => p.name)).toEqual(['Glycomet 500']);
  });

  it('a medicine that is only said to be running is not an order; "keep taking it" is', async () => {
    const out = await read(
      row({
        brand: 'Glycomet 500',
        frequency: 'OD',
        duration: 'CONTINUE',
        source_quote: 'yeh Glycomet 500 sugar ki chal rahi hai, roz kha rahi hai na',
      }),
      row({ brand: 'Dolo 650', source_quote: 'Dolo 650 jo chal rahi hai wahi lete rehna' }),
      row({ brand: 'Combiflam', dose: '1 tablet', source_quote: 'Combiflam ek goli leti ho' }),
      row({ brand: 'Glycomet 850', source_quote: 'Glycomet 850 leti hoon, teen baar lena pada' }),
    );
    expect(out.rx.medications.map((m) => m.brand)).toEqual(['Dolo 650', 'Combiflam']);
    expect(out.moved_to_prior_meds).toBe(2);
  });

  it('the same words filed twice, as an old medicine and as an order, are not an order', async () => {
    const old = { name: 'Glycomet 500', source_quote: 'Glycomet 500 chal rahi hai' };
    const draft = draftOf(
      [
        row({ brand: 'Glycomet 500', source_quote: 'Glycomet 500 chal rahi hai' }),
        row({ brand: 'Dolo 650', source_quote: 'Dolo 650 bhi le lena' }),
      ],
      { prior_meds_mentioned_not_prescribed: [old] },
    );
    const out = await postProcess({ draft, transcript: null, matcher: MASTER, providerId: 'x' });
    expect(out.rx.medications.map((m) => m.brand)).toEqual(['Dolo 650']);
    expect(out.rx.prior_meds_mentioned_not_prescribed).toEqual([old]);
  });
});
