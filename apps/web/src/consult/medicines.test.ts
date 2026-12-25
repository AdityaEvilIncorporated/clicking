import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { describeSafetyAlert, DOSE_OPTIONS, FREQUENCY_OPTIONS } from './medicines';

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

it('every dose and timing of the lists is in the highest-dose test (T-141)', () => {
  const file = new URL('../../../../packages/safety/src/dosing.test.ts', import.meta.url);
  const tested = readFileSync(file, 'utf8').split('const LISTED_DOSES')[1]?.split('describe(')[0];
  for (const { value } of [...DOSE_OPTIONS, ...FREQUENCY_OPTIONS]) {
    expect(tested).toMatch(new RegExp(`(^|[ '\\[])${value.replace('.', '\\.')}[':]`, 'm'));
  }
});
