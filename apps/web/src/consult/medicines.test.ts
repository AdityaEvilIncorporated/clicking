import { describe, expect, it } from 'vitest';
import { describeSafetyAlert } from './medicines';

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
});
