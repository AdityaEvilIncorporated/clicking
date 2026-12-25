import { describe, expect, it } from 'vitest';
import { ClinicPhoneSchema } from './settings-routes';

describe('the clinic’s phone (T-143)', () => {
  it('takes ten digits, with or without +91', () => {
    for (const typed of [
      '9820144120',
      '98201 44120',
      '+91 98201-44120',
      '919820144120',
      '09820144120',
    ]) {
      expect(ClinicPhoneSchema.parse(typed)).toBe('+919820144120');
    }
    expect(ClinicPhoneSchema.parse('+971 50 123 4567')).toBe('+971501234567');
  });

  it('says in words what is wrong', () => {
    for (const typed of ['982014412', '98201441200', '+9198201', 'abc', '']) {
      const result = ClinicPhoneSchema.safeParse(typed);
      expect(result.error?.issues[0]?.message).toBe(
        'Enter the phone as ten digits, with or without +91.',
      );
    }
  });
});
