import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { describeSafetyAlert, DOSE_OPTIONS, FREQUENCY_OPTIONS, newMedicine } from './medicines';

describe('the "Not checked for ..." note (T-057)', () => {
  const say = (...not_checked: ('allergy' | 'dose' | 'schedule')[]) =>
    describeSafetyAlert({ code: 'NOT_CHECKED', severity: 'warn', indexes: [0], not_checked });

  it('names each check that had nothing to work with', () => {
    expect(say('dose')).toMatch(/^Not checked for highest daily dose\. /);
    expect(say('allergy', 'schedule')).toMatch(
      /^Not checked for allergy group or legal schedule\. /,
    );
    expect(say('allergy', 'dose', 'schedule')).toMatch(
      /^Not checked for allergy group, highest daily dose or legal schedule\. /,
    );
  });

  it('says when the daily dose may be the open part (T-128)', () => {
    expect(say('dose')).toContain('could not add up its daily dose');
    expect(say('allergy', 'schedule')).not.toContain('add up');
  });

  it('names two substances that may be one medicine, without saying that they are (T-140)', () => {
    const words = describeSafetyAlert({
      code: 'NOT_CHECKED',
      severity: 'warn',
      indexes: [0, 1],
      not_checked: ['same_medicine'],
      names: ['amlodipine', 'amlodipine besylate'],
    });
    expect(words).toBe(
      'Not checked: these may be the same medicine (amlodipine, amlodipine besylate). Please check it yourself.',
    );
  });
});

describe('a medicine just added (T-142)', () => {
  const hit = (dosage_form: string | null) => ({
    drug_id: 'd1',
    brand_name: 'Test Med',
    generic_salt: 'test salt',
    strength: null,
    dosage_form,
    schedule: 'OTC' as const,
    score: 1,
    band: 'GREEN' as const,
    ingredients: [],
    drug_classes: [],
  });

  it('says nothing that nobody chose', () => {
    const empty = { dose: null, frequency: null, duration: null, instructions: null };
    expect(newMedicine('Test cream')).toMatchObject({ ...empty, route: null });
    expect(newMedicine(hit(null))).toMatchObject({ ...empty, route: null });
  });

  it('knows the way it is given only from its form in the list', () => {
    expect(newMedicine(hit('Tablet')).route).toBe('oral');
    expect(newMedicine(hit('immediate release tablet')).route).toBe('oral');
    expect(newMedicine(hit('Injectable solution')).route).toBe('intravenous');
    expect(newMedicine(hit('Cream')).route).toBe('topical');
  });
});

it('every dose and timing of the lists is in the highest-dose test (T-141)', () => {
  const file = new URL('../../../../packages/safety/src/dosing.test.ts', import.meta.url);
  const tested = readFileSync(file, 'utf8').split('const LISTED_DOSES')[1]?.split('describe(')[0];
  for (const { value } of [...DOSE_OPTIONS, ...FREQUENCY_OPTIONS]) {
    expect(tested).toMatch(new RegExp(`(^|[ '\\[])${value.replace('.', '\\.')}[':]`, 'm'));
  }
});
