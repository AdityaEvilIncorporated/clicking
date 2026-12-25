import type { RxDraftDrug } from '@clinic-os/schemas';
import { ScribeDraftSchema, type ScribeDraft } from '@clinic-os/scribe';
import { describe, expect, it } from 'vitest';
import { addToScribeDraft, emptyRxDraft, findUnconfirmedUngrounded } from '../lib/consult-api';

const med = (brand: string): RxDraftDrug => ({
  brand,
  generic_salt: 'Testamol',
  dose: '1 tablet',
  frequency: 'BD',
  duration: { value: 3, unit: 'days' },
  route: null,
  instructions: null,
  source_quote: `${brand} do baar`,
  confidence: null,
});
const heard = (brand: string): ScribeDraft => ({
  version: 1,
  rx: { ...emptyRxDraft(), medications: [med(brand)] },
  review: [
    {
      status: 'AMBER',
      flags: ['QUOTE_UNCHECKED'],
      grounding: { overlap: 1, speaker: 'unknown' },
      needs_doctor_input: [],
      removed: [],
      match: null,
      candidates: [],
    },
  ],
  alerts: [{ code: 'NOT_CHECKED', severity: 'warn', indexes: [0] }],
  moved_to_prior_meds: 0,
  approvable_as_is: false,
  provider: 'mock',
});

describe('a dictated clip added to what the scribe wrote', () => {
  it('keeps asking for Confirm on the earlier lines too (T-095)', () => {
    const both = addToScribeDraft(heard('Testolo'), heard('Testamox'));
    expect(ScribeDraftSchema.safeParse(both).success).toBe(true);
    expect(both.alerts.map((a) => a.indexes)).toEqual([[0], [1]]);
    const rx = { ...emptyRxDraft(), medications: [med('Testolo'), med('Testamox')] };
    expect(findUnconfirmedUngrounded(both, rx, new Set())).toEqual([0, 1]);
    // Without the earlier rows the first line would have gone through unread.
    expect(findUnconfirmedUngrounded(heard('Testamox'), rx, new Set())).toEqual([1]);
    // Heard but not in the list, and no salt was added: its name is confirmed too (D-057).
    const unlisted = { ...rx, medications: [{ ...med('Testolo'), generic_salt: null }] };
    expect(findUnconfirmedUngrounded(null, unlisted, new Set())).toEqual([0]);
  });
});
