import { describe, expect, it } from 'vitest';
import { CONSENT_NOTICE_VERSION, consentStanding, describeConsent } from '../consent';

const answer = (granted: boolean, notice_version = CONSENT_NOTICE_VERSION) => ({
  granted,
  notice_version,
  language: 'en' as const,
  // Already the 24th in India.
  recorded_at: '2026-12-23T20:00:00+00:00',
});

describe('where a patient stands', () => {
  it('counts only an agreement to the notice in use', () => {
    expect(consentStanding(null)).toBe('unanswered');
    expect(consentStanding(answer(true))).toBe('agreed');
    expect(consentStanding(answer(true, '2025-01-v1'))).toBe('outdated');
    expect(consentStanding(answer(false))).toBe('declined');
    // A no stays a no, whichever notice it was given to.
    expect(consentStanding(answer(false, '2025-01-v1'))).toBe('declined');
  });

  it('says it in one line, with the date in India, in English and Hindi', () => {
    expect(describeConsent(answer(true), 'en')).toBe('Agreed on 24 Dec 2026');
    expect(describeConsent(answer(false), 'en')).toBe('Said no on 24 Dec 2026');
    expect(describeConsent(answer(true, 'old'), 'en')).toContain('Ask again');
    expect(describeConsent(null, 'en')).toContain('not agreed');
    expect(describeConsent(answer(true), 'hi')).toMatch(/^24 .* 2026 को सहमति दी$/);
    expect(describeConsent(answer(false), 'hi')).toMatch(/^24 .* 2026 को मना किया$/);
  });
});
