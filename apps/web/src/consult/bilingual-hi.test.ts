// Unit tests for pure Hindi (Devanagari) clinical instruction phrasing pack (T-042).
import { describe, expect, it } from 'vitest';
import {
  formatDoseHi,
  formatDurationHi,
  formatFollowUpHi,
  formatFrequencyHi,
  formatMedicationInstructionHi,
  formatRouteHi,
  formatTimingInstructionHi,
  getHindiSectionLabels,
  hasDevanagari,
  hasLatinLetters,
  isSingleLanguageHindi,
} from './bilingual-hi';

function expectPureHindi(out: string | null) {
  expect(out).not.toBeNull();
  if (out === null) return;
  expect(hasDevanagari(out)).toBe(true);
  expect(hasLatinLetters(out)).toBe(false);
  expect(isSingleLanguageHindi(out)).toBe(true);
}

describe('script guards', () => {
  it('detects Devanagari vs ASCII Latin letters', () => {
    expect(isSingleLanguageHindi('खाना खाने के बाद')).toBe(true);
    expect(isSingleLanguageHindi('1-0-1 सुबह और रात')).toBe(true);
    expect(isSingleLanguageHindi('खाना After food')).toBe(false);
    expect(isSingleLanguageHindi('After food')).toBe(false);
    expect(hasLatinLetters('दवाइयां (Rx)')).toBe(true);
  });
});

describe('formatFrequencyHi', () => {
  it.each([
    'OD',
    'BD',
    'TDS',
    'QID',
    'HS',
    'SOS',
    'STAT',
    'Q4H',
    'Q6H',
    'Q8H',
    'Q12H',
    'ALT_DAY',
    'WEEKLY',
    'MONTHLY',
    '1-0-1',
    '0.5-0-0.5',
    '1-1-1-1',
    '0-0-1',
    'सुबह और शाम',
  ] as const)('formats %j in pure Devanagari', (freq) => {
    expectPureHindi(formatFrequencyHi(freq));
  });

  it('produces readable daily schedule labels and handles null/invalid safely', () => {
    expect(formatFrequencyHi('1-0-1')).toBe('सुबह 1, रात 1');
    expect(formatFrequencyHi('1-1-1-1')).toBe('सुबह 1, दोपहर 1, शाम 1, रात 1');
    expect(formatFrequencyHi('SOS')).toBe('ज़रूरत पड़ने पर');
    expect(formatFrequencyHi('PRN')).toBe('ज़रूरत पड़ने पर');
    expect(formatFrequencyHi('0-0-0')).toBeNull();
    expect(formatFrequencyHi('twice daily')).toBeNull();
    expect(formatFrequencyHi('toString')).toBeNull();
    expect(formatFrequencyHi(null)).toBeNull();
    expect(formatFrequencyHi('   ')).toBeNull();
  });
});

describe('formatDurationHi', () => {
  it('formats fixed durations and CONTINUE in pure Devanagari', () => {
    expect(formatDurationHi({ value: 5, unit: 'days' })).toBe('5 दिन तक');
    expect(formatDurationHi({ value: 2, unit: 'weeks' })).toBe('2 सप्ताह तक');
    expect(formatDurationHi({ value: 1, unit: 'months' })).toBe('1 महीने तक');
    expect(formatDurationHi({ value: 3, unit: 'months' })).toBe('3 महीने तक');
    expect(formatDurationHi('CONTINUE')).toBe('अगली जांच तक जारी रखें');
    expectPureHindi(formatDurationHi({ value: 5, unit: 'days' }));
  });

  it('returns null for null/undefined/non-positive durations (never guesses)', () => {
    expect(formatDurationHi(null)).toBeNull();
    expect(formatDurationHi(undefined)).toBeNull();
    expect(formatDurationHi({ value: 0, unit: 'days' })).toBeNull();
    expect(formatDurationHi({ value: -3, unit: 'weeks' })).toBeNull();
  });
});

describe('formatRouteHi', () => {
  it.each([
    'oral',
    'topical',
    'inhalation',
    'nasal',
    'ophthalmic',
    'otic',
    'sublingual',
    'rectal',
    'vaginal',
    'intramuscular',
    'intravenous',
    'subcutaneous',
  ] as const)('formats route %j in pure Devanagari', (route) => {
    expectPureHindi(formatRouteHi(route));
  });

  it('returns null for null/undefined/unknown route', () => {
    expect(formatRouteHi(null)).toBeNull();
    expect(formatRouteHi(undefined)).toBeNull();
  });
});

describe('formatDoseHi', () => {
  it.each([
    ['1 tablet', '1 गोली'],
    ['2 tablets', '2 गोलियां'],
    ['0.5 tablet', 'आधी गोली'],
    ['1/2 tab', 'आधी गोली'],
    ['1 capsule', '1 कैप्सूल'],
    ['5 ml', '5 मिली'],
    ['2 drops', '2 बूंदें'],
    ['1 drop', '1 बूंद'],
    ['1 teaspoon', '1 छोटा चम्मच'],
    ['2 teaspoons', '2 छोटे चम्मच'],
    ['10 mg', '10 मिग्रा'],
    ['0.5 ml', 'आधा मिली'],
    ['apply thin layer', 'पतली परत लगाएं'],
    ['1 गोली', '1 गोली'],
  ])('%j → %j', (input, want) => {
    const out = formatDoseHi(input);
    expect(out).toBe(want);
    expectPureHindi(out);
  });

  it('returns null for null, blank, invalid, or untranslatable English dose text', () => {
    expect(formatDoseHi(null)).toBeNull();
    expect(formatDoseHi('')).toBeNull();
    expect(formatDoseHi('0 tablets')).toBeNull();
    expect(formatDoseHi('unusual custom dose')).toBeNull();
  });
});

describe('formatTimingInstructionHi', () => {
  it.each([
    'after food',
    'before breakfast',
    'empty stomach',
    'at bedtime',
    'with warm water',
    'with milk',
    'shake well before use',
    'if fever or pain',
    'if vomiting',
    'do not chew',
    'rinse mouth after use',
    'complete full course',
    'after food, with warm water',
    'खाना खाने के बाद',
  ])('translates %j into pure Devanagari', (text) => {
    expectPureHindi(formatTimingInstructionHi(text));
  });

  it('returns null for null/blank or any untranslated English clause (strict single-language)', () => {
    expect(formatTimingInstructionHi(null)).toBeNull();
    expect(formatTimingInstructionHi('   ')).toBeNull();
    expect(formatTimingInstructionHi('custom English note')).toBeNull();
    expect(formatTimingInstructionHi('after food, custom English note')).toBeNull();
  });
});

describe('formatFollowUpHi', () => {
  it('formats known follow-up days and conditions in pure Devanagari', () => {
    const out = formatFollowUpHi({
      after_days: 5,
      condition: 'if fever persists',
      source_quote: null,
    });
    expect(out).toBe('5 दिन बाद पुनः दिखाएं · बुखार जारी रहने पर');
    expectPureHindi(out);
  });

  it('drops untranslated English conditions rather than mixing EN/HI labels', () => {
    const out = formatFollowUpHi({
      after_days: 7,
      condition: 'call receptionist on monday',
      source_quote: null,
    });
    expect(out).toBe('7 दिन बाद पुनः दिखाएं');
    expectPureHindi(out);
  });

  it('passes through pure Devanagari conditions and handles null safely', () => {
    expect(formatFollowUpHi(null)).toBeNull();
    expect(formatFollowUpHi({ after_days: null, condition: null, source_quote: null })).toBeNull();
    expectPureHindi(
      formatFollowUpHi({ after_days: null, condition: 'बुखार बढ़ने पर तुरंत आएं', source_quote: null }),
    );
  });
});

describe('formatMedicationInstructionHi', () => {
  it('combines all present fields into one clean single-language Hindi line', () => {
    const out = formatMedicationInstructionHi({
      dose: '1 tablet',
      frequency: 'TDS',
      duration: { value: 5, unit: 'days' },
      route: 'oral',
      instructions: 'after food, with warm water',
    });
    expect(out).toBe(
      '1 गोली · सुबह, दोपहर और रात (1-1-1) · मुंह से लें · खाना खाने के बाद, गुनगुने पानी के साथ · 5 दिन तक',
    );
    expectPureHindi(out);
  });

  it('omits null fields without inventing unspoken doses/frequencies/durations', () => {
    const out = formatMedicationInstructionHi({
      dose: null,
      frequency: 'SOS',
      duration: null,
      route: null,
      instructions: 'if fever',
    });
    expect(out).toBe('ज़रूरत पड़ने पर · बुखार होने पर');
    expectPureHindi(out);

    expect(
      formatMedicationInstructionHi({
        dose: null,
        frequency: null,
        duration: null,
        route: null,
        instructions: null,
      }),
    ).toBeNull();
  });
});

describe('getHindiSectionLabels', () => {
  it('returns pure Devanagari headings with zero Latin letters', () => {
    const labels = getHindiSectionLabels();
    for (const value of Object.values(labels)) {
      expectPureHindi(value);
    }
  });
});
