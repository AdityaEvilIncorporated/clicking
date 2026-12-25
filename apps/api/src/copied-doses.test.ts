import type { RxDraft, RxDraftDrug } from '@clinic-os/schemas';
import { describe, expect, it } from 'vitest';
import { openCopiedDoses, placesIn } from './copied-doses';

const med = (brand: string, change: Partial<RxDraftDrug> = {}): RxDraftDrug => ({
  brand,
  generic_salt: 'test salt',
  dose: '1 tablet',
  frequency: 'BD',
  duration: { value: 5, unit: 'days' },
  route: null,
  instructions: null,
  source_quote: null,
  confidence: null,
  ...change,
});
const rx = (...medications: RxDraftDrug[]): RxDraft => ({
  chief_complaints: [],
  diagnosis: [],
  investigations: [],
  advice: [],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: null,
  audio_quality: null,
  medications,
});

describe('copied doses that still need confirming (T-144)', () => {
  const saved = rx(med('Test A'), med('Test B'), med('Test C'));

  it('stay open when nothing about the dose changed', () => {
    expect(openCopiedDoses(saved, [0, 2], saved)).toEqual([0, 2]);
    expect(openCopiedDoses(saved, [], saved)).toEqual([]);
    const other = rx(med(' test a ', { instructions: 'After food', route: 'oral' }));
    expect(openCopiedDoses(rx(med('Test A')), [0], other)).toEqual([0]);
  });

  it('count as confirmed with a new dose, frequency or duration, as on the screen', () => {
    for (const change of [
      { dose: '2 tablets' },
      { frequency: 'OD' },
      { duration: { value: 3, unit: 'days' } },
    ] satisfies Partial<RxDraftDrug>[]) {
      const next = rx(med('Test A', change), med('Test B'), med('Test C'));
      expect(openCopiedDoses(saved, [0, 1], next)).toEqual([1]);
    }
  });

  it('are not confirmed by a new name alone', () => {
    const next = rx(med('Test A'), med('Test Z'), med('Test C'));
    expect(openCopiedDoses(saved, [1], next)).toEqual([1]);
  });

  it('follow their medicine when another one is removed or added', () => {
    expect(openCopiedDoses(saved, [0, 2], rx(med('Test B'), med('Test C')))).toEqual([1]);
    expect(openCopiedDoses(saved, [0], rx(med('New'), ...saved.medications))).toEqual([1]);
    expect(openCopiedDoses(saved, [0, 1, 2], rx(med('Test Z')))).toEqual([]);
  });

  it('are told apart when the same medicine is there twice', () => {
    const twice = rx(med('Test A'), med('Test A'));
    expect(openCopiedDoses(twice, [0, 1], twice)).toEqual([0, 1]);
    expect(openCopiedDoses(twice, [0], twice)).toEqual([0]);
  });

  it('ignores places that do not exist', () => {
    expect(placesIn(saved, [2, 9, 0, 2])).toEqual([0, 2]);
    expect(openCopiedDoses(saved, [7], saved)).toEqual([]);
  });
});
