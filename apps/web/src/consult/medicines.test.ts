import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  allergyUnchecked,
  describeSafetyAlert,
  DOSE_OPTIONS,
  enterPick,
  FREQUENCY_OPTIONS,
  newMedicine,
} from './medicines';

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

describe('Enter in Add medicine, with nothing chosen', () => {
  const hit = (brand_name: string, band: 'GREEN' | 'AMBER' | 'RED') => ({
    drug_id: brand_name,
    brand_name,
    generic_salt: 'testol',
    strength: null,
    dosage_form: 'tablet',
    schedule: 'H' as const,
    score: 0.5,
    band,
    ingredients: [],
    drug_classes: [],
  });

  it('never adds a medicine with another name', () => {
    expect(enterPick('Curewell Forte', [hit('Cralf-O', 'RED')])).toBeNull();
  });

  it('never chooses one of several strengths', () => {
    expect(enterPick('Dolo', [hit('Dolo 1 g', 'AMBER'), hit('Dolo 650', 'AMBER')])).toBeNull();
  });

  it('adds the medicine that was named in full, wherever it stands', () => {
    const full = hit('Dolo 650', 'GREEN');
    expect(enterPick('Dolo 650', [full, hit('Dolo 500', 'RED')])).toBe(full);
    expect(enterPick('Dolo 650', [hit('Dolo 500', 'RED'), full])).toBe(full);
  });

  it('adds the typed words when nothing is like them', () => {
    expect(enterPick('Village Mix', [])).toBe('Village Mix');
  });
});

describe('the recorded allergy on a medicine that was not checked for it', () => {
  const alert = (not_checked: ('allergy' | 'dose' | 'same_medicine')[], names?: string[]) => ({
    code: 'NOT_CHECKED' as const,
    severity: 'warn' as const,
    indexes: [0],
    not_checked,
    ...(names ? { names } : {}),
  });

  it('counts a listed medicine without an allergy group, and nothing else', () => {
    expect(allergyUnchecked(alert(['allergy']))).toBe(true);
    expect(allergyUnchecked(alert(['dose']))).toBe(false);
    expect(allergyUnchecked(alert(['same_medicine'], ['a', 'b']))).toBe(false);
  });
});
