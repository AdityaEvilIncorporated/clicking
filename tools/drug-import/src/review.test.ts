import { describe, expect, it } from 'vitest';
import { readReviewSheet, writeReviewSheet, type SheetRow } from './review';

// Made-up substances, limits and sources. Not clinical guidance.
const empty: SheetRow = {
  salt: 'madeupamol',
  examples: ['Madol 500 mg', 'Madol 650 mg'],
  schedule: null,
  schedule_source: null,
  allergy_groups: null,
  allergy_words: null,
  allergy_source: null,
  dose_reviewed: null,
  max_daily_mg: null,
  dose_source: null,
  pharmacist_name: null,
  signed_on: null,
};
const HEAD =
  'substance,example_brands,schedule,schedule_source,allergy_group,allergy_words,allergy_source,highest_daily_dose_mg,dose_source,signed,signed_before\n';

describe('review sheet', () => {
  it('starts unsigned: sending it back untouched signs nothing', () => {
    const r = readReviewSheet(writeReviewSheet([empty, { ...empty, salt: 'samplicillin' }]));
    expect(r).toEqual({ signed: [], unsigned: 2, problems: [] });
  });

  it('shows earlier signatures but needs a new "yes"', () => {
    const csv = writeReviewSheet([
      {
        ...empty,
        schedule: 'H',
        schedule_source: 'Test source',
        pharmacist_name: 'Test Pharmacist',
        signed_on: '2026-12-24',
      },
    ]);
    expect(csv).toContain('"Test Pharmacist, 2026-12-24"');
    expect(readReviewSheet(csv).signed).toEqual([]);
  });

  it('reads a signed row; an empty cell stays unknown and "none" is an answer', () => {
    const r = readReviewSheet(
      HEAD +
        'Samplicillin,,h1,Test rules,Testicillins; Mockicillins,testicillin,Test book,none,Test book,Yes,\n' +
        'madeupamol,,,,,,,4000,Test book,yes,\n',
    );
    expect(r.problems).toEqual([]);
    expect(r.signed).toEqual([
      {
        salt: 'samplicillin',
        schedule: 'H1',
        schedule_source: 'Test rules',
        allergy_groups: ['testicillins', 'mockicillins'],
        allergy_words: ['testicillin'],
        allergy_source: 'Test book',
        dose_reviewed: true,
        max_daily_mg: null,
        dose_source: 'Test book',
      },
      {
        salt: 'madeupamol',
        schedule: null,
        schedule_source: null,
        allergy_groups: null,
        allergy_words: [],
        allergy_source: null,
        dose_reviewed: true,
        max_daily_mg: 4000,
        dose_source: 'Test book',
      },
    ]);
  });

  it.each([
    ['a,,H,,,,,,,yes,', 'schedule has no source'],
    ['a,,Q,s,,,,,,yes,', 'schedule must be'],
    ['a,,,,g,,,,,yes,', 'allergy group has no source'],
    ['a,,,,,word,s,,,yes,', 'allergy words without a group'],
    ['a,,,,,,,4000,,yes,', 'highest daily dose has no source'],
    ['a,,,,,,,4 g,s,yes,', 'plain number'],
    ['a,,,,,,,"4,000",s,yes,', 'plain number'],
    ['a,,,,,,,0,s,yes,', 'plain number'],
    ['a,,,,,,,1,s,yes,\na,,,,,,,1,s,yes,', 'twice'],
  ])('refuses %s', (row, problem) => {
    expect(readReviewSheet(`${HEAD}${row}\n`).problems[0]?.problem).toContain(problem);
  });

  it('a name can never run as a formula, and comes back unchanged', () => {
    const csv = writeReviewSheet([{ ...empty, salt: '=madeup' }]);
    expect(csv).toContain("\r\n'=madeup,");
    const signed = csv.replace(/,,(\r\n)$/, ',yes,$1');
    expect(readReviewSheet(signed).signed[0]?.salt).toBe('=madeup');
  });
});
