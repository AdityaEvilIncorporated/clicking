import { describe, expect, it } from 'vitest';
import {
  doseSupported,
  durationSupported,
  frequencySupported,
  numbersInTokens,
  tokenize,
} from '../src/index';

describe('Hindi script in a transcript (T-122)', () => {
  const said = tokenize('डोलो 650 एक गोली दिन में तीन बार, पाँच दिन।');

  it('reads the dose, how often and how long', () => {
    expect(doseSupported('1 tablet', said)).toBe(true);
    expect(frequencySupported('TDS', said)).toBe(true);
    expect(durationSupported({ value: 5, unit: 'days' }, said)).toBe(true);
  });

  it('still removes what was not said', () => {
    expect(doseSupported('2 tablets', said)).toBe(false);
    expect(frequencySupported('BD', said)).toBe(false);
    expect(durationSupported({ value: 7, unit: 'days' }, said)).toBe(false);
  });

  it('tells "give" from the number two, and reads Hindi digits', () => {
    expect(numbersInTokens(tokenize('डोलो दे दो'))).toEqual(new Set());
    expect(numbersInTokens(tokenize('दो गोली'))).toEqual(new Set([2]));
    expect(numbersInTokens(tokenize('६५०'))).toEqual(new Set([650]));
  });

  it('keeps a word whole, with its vowel signs', () => {
    expect(tokenize('बुखार')).toEqual(['बुखार']);
    expect(tokenize('हफ़्ते')).toEqual(tokenize('हफ्ते'));
  });

  it('recognizes Hindi max-cap wording so TDS is stripped like Roman Hinglish', () => {
    const maxCap = tokenize('बुखार आए तो Dolo 650 एक गोली ले सकते हो, दिन में ज्यादा से ज्यादा तीन बार');
    expect(frequencySupported('TDS', maxCap)).toBe(false);
    const sosQuote = tokenize(
      'अगर बुखार आए तो Dolo 650 एक गोली ले सकते हो, दिन में ज्यादा से ज्यादा तीन बार',
    );
    expect(frequencySupported('TDS', sosQuote)).toBe(false);
    expect(frequencySupported('SOS', sosQuote)).toBe(true);
  });
});
