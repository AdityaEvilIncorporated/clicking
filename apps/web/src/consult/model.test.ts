import { RxDraftSchema, type RxDraft } from '@clinic-os/schemas';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_RX,
  blankMed,
  draftFromSlot,
  emptyForm,
  formFromRx,
  mergeDraft,
  rxFromForm,
  splitList,
} from './model';

// Synthetic data only.
const RX: RxDraft = {
  ...EMPTY_RX,
  chief_complaints: [{ text: 'Fever', source_quote: 'bukhar hai', confidence: 0.9 }],
  diagnosis: [
    {
      text: 'Viral fever',
      certainty: 'provisional',
      source_quote: 'viral lagta hai',
      confidence: null,
    },
  ],
  advice: [{ text: 'Rest', source_quote: 'aaram karo' }],
  follow_up: { after_days: 3, condition: null, source_quote: 'teen din baad' },
  medications: [blankMed({ brand: 'Dolo 650', generic_salt: 'Paracetamol 650 mg', dose: null })],
};

describe('consult form model', () => {
  it('round-trips an AI draft and keeps quotes for unchanged text', () => {
    const form = formFromRx(RX, null, { fromAi: true });
    expect(form.rows[0]?.unconfirmed).toBe(true); // no review → explicit Keep needed
    const back = rxFromForm(form);
    expect(RxDraftSchema.safeParse(back).success).toBe(true);
    expect(back).toEqual(RX);
  });

  it('drops a quote once the doctor rewrites the text, and keeps nulls null', () => {
    const form = {
      ...formFromRx(RX, null, { fromAi: false }),
      complaints: 'Fever, cough',
      followUpDays: 5,
    };
    const rx = rxFromForm(form);
    expect(rx.chief_complaints).toEqual([
      { text: 'Fever', source_quote: 'bukhar hai', confidence: 0.9 },
      { text: 'cough', source_quote: null, confidence: null },
    ]);
    expect(rx.follow_up).toEqual({ after_days: 5, condition: null, source_quote: null });
    expect(rx.medications[0]?.dose).toBeNull();
    expect(form.rows[0]?.unconfirmed).toBe(false);
  });

  it('reads ScribeDraft or RxDraft from a slot, and refuses anything else', () => {
    expect(draftFromSlot(RX)?.review).toBeNull();
    expect(draftFromSlot({ medications: 'x' })).toBeNull();
    expect(draftFromSlot(null)).toBeNull();
    const scribe = {
      version: 1,
      rx: RX,
      review: [
        {
          status: 'GREEN',
          flags: [],
          grounding: { overlap: 1, speaker: 'doctor' },
          needs_doctor_input: [],
          removed: [],
          match: {
            drug_id: 'd1',
            brand: 'Dolo 650',
            generic_salt: 'Paracetamol 650 mg',
            score: 0.97,
            band: 'GREEN',
          },
          candidates: [],
        },
      ],
      alerts: [],
      moved_to_prior_meds: 0,
      approvable_as_is: false,
      provider: 'mock',
    };
    const d = draftFromSlot(scribe);
    expect(d?.review).toHaveLength(1);
    const form = formFromRx(RX, d?.review ?? null, { fromAi: true });
    expect(form.rows[0]).toMatchObject({ drugId: 'd1', unconfirmed: false });
  });

  it('merges a late draft into what the doctor already typed', () => {
    const typed = { ...emptyForm(), complaints: 'Headache', rows: [] };
    const merged = mergeDraft(typed, { rx: RX, review: null });
    expect(merged.complaints).toBe('Headache');
    expect(merged.diagnosis).toBe('Viral fever');
    expect(merged.rows).toHaveLength(1);
    expect(mergeDraft(emptyForm(), { rx: RX, review: null }).complaints).toBe('Fever');
  });

  it('splits lists on commas, semicolons and new lines', () => {
    expect(splitList(' a, b ;c\n\n')).toEqual(['a', 'b', 'c']);
  });
});
