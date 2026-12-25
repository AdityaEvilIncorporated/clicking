import { describe, expect, it } from 'vitest';
import {
  ApprovableRxDrugSchema,
  ApprovableRxSchema,
  FrequencySchema,
  RxDraftDrugSchema,
  RxDraftSchema,
  missingForApproval,
} from '../index';
import { drug, omit, rx } from './fixtures';

describe('RxDraftDrugSchema', () => {
  it('accepts a complete medicine row', () => {
    expect(RxDraftDrugSchema.safeParse(drug()).success).toBe(true);
  });

  it('accepts every clinical field as null when unspoken', () => {
    const allNull = drug({
      generic_salt: null,
      dose: null,
      frequency: null,
      duration: null,
      route: null,
      instructions: null,
      source_quote: null,
      confidence: null,
    });
    expect(RxDraftDrugSchema.safeParse(allNull).success).toBe(true);
  });

  it('rejects a row with neither brand nor generic_salt', () => {
    expect(RxDraftDrugSchema.safeParse(drug({ brand: null, generic_salt: null })).success).toBe(
      false,
    );
  });

  it('rejects an empty string standing in for a missing dose (must be null)', () => {
    expect(RxDraftDrugSchema.safeParse(drug({ dose: '' })).success).toBe(false);
    expect(RxDraftDrugSchema.safeParse(drug({ dose: '   ' })).success).toBe(false);
  });

  it('rejects a missing key: unspoken means explicit null, not absent', () => {
    expect(RxDraftDrugSchema.safeParse(omit(drug(), 'dose')).success).toBe(false);
  });

  it('rejects unrequested keys', () => {
    expect(RxDraftDrugSchema.safeParse(drug({ suggested_dose: '500 mg' })).success).toBe(false);
  });

  it('rejects confidence outside 0..1 and an unknown route', () => {
    expect(RxDraftDrugSchema.safeParse(drug({ confidence: 1.2 })).success).toBe(false);
    expect(RxDraftDrugSchema.safeParse(drug({ route: 'by mouth' })).success).toBe(false);
  });

  it('rejects a malformed duration', () => {
    expect(
      RxDraftDrugSchema.safeParse(drug({ duration: { value: 0, unit: 'days' } })).success,
    ).toBe(false);
    expect(
      RxDraftDrugSchema.safeParse(drug({ duration: { value: 3, unit: 'years' } })).success,
    ).toBe(false);
    expect(RxDraftDrugSchema.safeParse(drug({ duration: '3 days' })).success).toBe(false);
    expect(RxDraftDrugSchema.safeParse(drug({ duration: 'continue' })).success).toBe(false);
  });

  it('accepts CONTINUE for a long-term medicine', () => {
    expect(RxDraftDrugSchema.safeParse(drug({ duration: 'CONTINUE' })).success).toBe(true);
    expect(ApprovableRxDrugSchema.safeParse(drug({ duration: 'CONTINUE' })).success).toBe(true);
  });
});

describe('FrequencySchema', () => {
  it.each([
    'OD',
    'BD',
    'TDS',
    'QID',
    'HS',
    'SOS',
    'Q6H',
    'ALT_DAY',
    'MONTHLY',
    '1-0-1',
    '1-1-1-1',
    '0.5-0-0.5',
  ])('accepts %s', (f) => {
    expect(FrequencySchema.safeParse(f).success).toBe(true);
  });
  it.each(['', 'thrice', 'tds', '1-0', '1-0-1-1-1', 'a-b-c'])('rejects %j', (f) => {
    expect(FrequencySchema.safeParse(f).success).toBe(false);
  });
});

describe('null dose: valid draft, blocked approval (AGENTS A1.3)', () => {
  for (const field of ['dose', 'frequency', 'duration'] as const) {
    it(`a null ${field} is a valid RxDraft but not an ApprovableRx`, () => {
      const draft = rx({ medications: [drug(), drug({ [field]: null })] });
      expect(RxDraftSchema.safeParse(draft).success).toBe(true);
      const approval = ApprovableRxSchema.safeParse(draft);
      expect(approval.success).toBe(false);
      expect(
        approval.error?.issues.some((i) => i.path.join('.') === `medications.1.${field}`),
      ).toBe(true);
      expect(ApprovableRxDrugSchema.safeParse(drug({ [field]: null })).success).toBe(false);
    });
  }

  it('a fully specified draft is approvable', () => {
    expect(ApprovableRxSchema.safeParse(rx()).success).toBe(true);
  });

  it('an Rx with advice only and no medicines is approvable', () => {
    expect(ApprovableRxSchema.safeParse(rx({ medications: [] })).success).toBe(true);
  });

  it('approval still allows nulls in optional fields (route, instructions, source_quote)', () => {
    const typedByDoctor = drug({
      route: null,
      instructions: null,
      source_quote: null,
      confidence: null,
    });
    expect(ApprovableRxSchema.safeParse(rx({ medications: [typedByDoctor] })).success).toBe(true);
  });

  it('a medicine without a salt can be approved, one without any name can not (D-057)', () => {
    const draft = RxDraftSchema.parse(rx({ medications: [drug({ generic_salt: null })] }));
    expect(missingForApproval(draft)).toEqual([]);
    expect(ApprovableRxSchema.safeParse(draft).success).toBe(true);
    const nameless = rx({ medications: [drug({ brand: null, generic_salt: null })] });
    expect(ApprovableRxSchema.safeParse(nameless).success).toBe(false);
  });

  it('missingForApproval lists exactly the blocking cells', () => {
    const draft = RxDraftSchema.parse(
      rx({
        medications: [drug(), drug({ dose: null, duration: null }), drug({ frequency: null })],
      }),
    );
    expect(missingForApproval(draft)).toEqual([
      { index: 1, field: 'dose' },
      { index: 1, field: 'duration' },
      { index: 2, field: 'frequency' },
    ]);
    expect(missingForApproval(RxDraftSchema.parse(rx()))).toEqual([]);
  });
});

describe('RxDraftSchema', () => {
  it('accepts an empty draft (scribe heard nothing clinical)', () => {
    const empty = rx({
      chief_complaints: [],
      diagnosis: [],
      investigations: [],
      advice: [],
      follow_up: null,
      audio_quality: 'incomplete',
      medications: [],
    });
    expect(RxDraftSchema.safeParse(empty).success).toBe(true);
  });

  it('accepts prior meds the patient mentioned, kept apart from medications', () => {
    const draft = rx({
      prior_meds_mentioned_not_prescribed: [
        { name: 'Testbrand Old', source_quote: 'kal liya tha' },
      ],
    });
    expect(RxDraftSchema.safeParse(draft).success).toBe(true);
  });

  it('rejects unrequested top-level keys (e.g. an AI-suggested diagnosis list)', () => {
    expect(RxDraftSchema.safeParse(rx({ suggested_diagnoses: ['x'] })).success).toBe(false);
  });

  it('rejects a bad diagnosis certainty, audio flag, or follow-up', () => {
    expect(
      RxDraftSchema.safeParse(
        rx({
          diagnosis: [{ text: 'x', certainty: 'likely', source_quote: null, confidence: null }],
        }),
      ).success,
    ).toBe(false);
    expect(RxDraftSchema.safeParse(rx({ audio_quality: 'bad' })).success).toBe(false);
    expect(
      RxDraftSchema.safeParse(
        rx({ follow_up: { after_days: -1, condition: null, source_quote: null } }),
      ).success,
    ).toBe(false);
  });

  it('rejects a draft missing a section', () => {
    expect(RxDraftSchema.safeParse(omit(rx(), 'medications')).success).toBe(false);
  });
});
