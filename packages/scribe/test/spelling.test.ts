import { describe, expect, it } from 'vitest';
import type { RxDraft } from '@clinic-os/schemas';
import {
  COMMON_BRANDS,
  alignFormularyBrand,
  correctBrandSpelling,
  createListMatcher,
  isSafeSpellingFix,
  postProcess,
} from '../src/index';

// Made-up phrases and brand spelling tests only (D-004).

describe('isSafeSpellingFix (T-125 step 3)', () => {
  it.each([
    ['Zental 400', 'Zentel 400'],
    ['Zental 400', 'Zentel'],
    ['Azeetral 500', 'Azithral 500'],
    ['Azeetral 500', 'Azithral'],
    ['Pantocyd', 'Pantocid'],
    ['Augmenten 625', 'Augmentin 625'],
    ['Glycomat GP2', 'Glycomet GP2'],
  ])('accepts pure spelling typo %s → %s', (heard, target) => {
    expect(isSafeSpellingFix(heard, target)).toBe(true);
  });

  it.each([
    ['Montek LC', 'Montair LC'],
    ['Ascoril LS', 'Sporlac LS'],
    ['Pan 40', 'Pan-D'],
    ['Pan', 'Pan-D'],
    ['Telma', 'Telma H'],
    ['Telma 40', 'Telma H'],
    ['Glycomet', 'Glycomet GP'],
    ['Glycomet GP1', 'Glycomet GP2'],
    ['Glycomet GP', 'Glycomet GP2'],
    ['Foracort 200', 'Foracort 400'],
    ['Zerodol P', 'Zerodol SP'],
    ['Ciplox', 'Oflox'],
    ['Ciplox', 'Norflox'],
    ['Oflox', 'Norflox'],
    ['Betnovate N', 'Betnovate C'],
    ['Doro 650', 'Dolo 650'],
    ['Zentel 400', 'Zentel 400'],
    ['Pan-D', 'Pan-D'],
  ])('refuses unsafe or no-op pair %s → %s', (heard, target) => {
    expect(isSafeSpellingFix(heard, target)).toBe(false);
  });
});

describe('correctBrandSpelling', () => {
  it('fixes typo from formulary first and preserves heard strength when bare', () => {
    expect(
      correctBrandSpelling('Zental 400', {
        formulary: ['Zentel 400', 'Dolo 650'],
        spellings: COMMON_BRANDS,
      }),
    ).toBe('Zentel 400');
    expect(
      correctBrandSpelling('Zental 400', {
        formulary: ['Zentel'],
        spellings: [],
      }),
    ).toBe('Zentel 400');
  });

  it('falls back to COMMON_BRANDS when formulary has no match', () => {
    expect(
      correctBrandSpelling('Azeetral 500', {
        formulary: ['Dolo 650'],
        spellings: COMMON_BRANDS,
      }),
    ).toBe('Azithral 500');
    expect(correctBrandSpelling('Pantocyd', { spellings: COMMON_BRANDS })).toBe('Pantocid');
  });

  it('returns null when two distinct brands match ambiguously', () => {
    expect(
      correctBrandSpelling('Zental 400', {
        formulary: ['Zentel 400', 'Zyntol 400'],
      }),
    ).toBeNull();
  });

  it('never joins distinct medicines even if close', () => {
    expect(correctBrandSpelling('Montek LC', { formulary: ['Montair LC'] })).toBeNull();
    expect(correctBrandSpelling('Ascoril LS', { formulary: ['Sporlac LS'] })).toBeNull();
    expect(correctBrandSpelling('Foracort 200', { formulary: ['Foracort 400'] })).toBeNull();
    expect(correctBrandSpelling('Doro 650', { formulary: ['Dolo 650'] })).toBeNull();
  });
});

describe('postProcess spelling integration', () => {
  const draftOf = (brand: string, quote: string): RxDraft => ({
    chief_complaints: [],
    diagnosis: [],
    investigations: [],
    advice: [],
    prior_meds_mentioned_not_prescribed: [],
    follow_up: null,
    audio_quality: 'ok',
    medications: [
      {
        brand,
        generic_salt: null,
        dose: '1 tablet',
        frequency: 'OD',
        duration: { value: 1, unit: 'days' },
        route: null,
        instructions: null,
        source_quote: quote,
        confidence: 0.9,
      },
    ],
  });

  it('corrects Zental 400 to Zentel 400 while keeping quote verbatim and requiring doctor confirm', async () => {
    const quote = 'Zental 400 ek goli raat ko, ek din.';
    const out = await postProcess({
      transcript: `PATIENT: Pet mein dard hai.\nDOCTOR: ${quote}`,
      matcher: createListMatcher(['Zentel 400', 'Dolo 650']),
      formulary: ['Zentel 400', 'Dolo 650'],
      providerId: 'test',
      draft: draftOf('Zental 400', quote),
    });

    expect(out.rx.medications[0]?.brand).toBe('Zentel 400');
    expect(out.rx.medications[0]?.source_quote).toBe(quote);
    expect(out.rx.medications[0]?.generic_salt).toBeNull();
    expect(out.review[0]?.candidates[0]?.brand).toBe('Zentel 400');
    expect(out.review[0]?.match).toBeNull();
    expect(out.review[0]?.needs_doctor_input).toContain('drug');
    expect(out.approvable_as_is).toBe(false);
  });

  it('leaves exact master matches untouched', async () => {
    const quote = 'Zental 400 ek goli raat ko, ek din.';
    const out = await postProcess({
      transcript: `DOCTOR: ${quote}`,
      matcher: createListMatcher(['Zental 400', 'Zentel 400']),
      formulary: ['Zentel 400'],
      providerId: 'test',
      draft: draftOf('Zental 400', quote),
    });

    expect(out.rx.medications[0]?.brand).toBe('Zental 400');
    expect(out.review[0]?.match?.brand).toBe('Zental 400');
  });

  it('does not rewrite ungrounded rows', async () => {
    const out = await postProcess({
      transcript: 'DOCTOR: Dolo 650 ek goli roz.',
      matcher: createListMatcher(['Zentel 400', 'Dolo 650']),
      formulary: ['Zentel 400'],
      providerId: 'test',
      draft: draftOf('Zental 400', 'Zental 400 ek goli raat ko, ek din.'),
    });

    expect(out.rx.medications[0]?.brand).toBe('Zental');
    expect(out.review[0]?.status).toBe('RED');
  });

  it('canonicalizes GREEN match brand name to drug master spelling (e.g. Ascoril LS syrup → Ascoril LS)', async () => {
    const quote = 'Ascoril LS syrup 10 ml din mein teen baar paanch din.';
    const out = await postProcess({
      transcript: `DOCTOR: ${quote}`,
      matcher: createListMatcher(['Ascoril LS']),
      formulary: ['Ascoril LS'],
      providerId: 'test',
      draft: draftOf('Ascoril LS syrup', quote),
    });

    expect(out.rx.medications[0]?.brand).toBe('Ascoril LS');
    expect(out.review[0]?.match?.brand).toBe('Ascoril LS');
  });

  it('promotes bare brand to spoken form variant only when form word was said contiguously', async () => {
    const withCream = 'Main Lulican cream likh raha hoon, ek goli raat ko, ek din.';
    const promoted = await postProcess({
      transcript: `DOCTOR: ${withCream}`,
      matcher: createListMatcher(['Lulican cream', 'Allegra 120']),
      formulary: ['Lulican cream'],
      providerId: 'test',
      draft: draftOf('Lulican', withCream),
    });
    expect(promoted.rx.medications[0]?.brand).toBe('Lulican cream');
    expect(promoted.review[0]?.match?.brand).toBe('Lulican cream');

    const withoutCream = 'Main Lulican likh raha hoon, ek goli raat ko, ek din.';
    const kept = await postProcess({
      transcript: `DOCTOR: ${withoutCream}`,
      matcher: createListMatcher(['Lulican cream', 'Allegra 120']),
      formulary: ['Lulican cream'],
      providerId: 'test',
      draft: draftOf('Lulican', withoutCream),
    });
    expect(kept.rx.medications[0]?.brand).toBe('Lulican');
    expect(kept.review[0]?.match).toBeNull();
  });

  it('runs spelling correction after heardName recovers spoken misspelling (monteair lc → Montair LC)', async () => {
    const quote = 'raat ko monteair lc le lena.';
    const out = await postProcess({
      transcript: `DOCTOR: ${quote}`,
      matcher: createListMatcher(['Montek LC Kid', 'Montair LC']),
      formulary: ['Montair LC'],
      providerId: 'test',
      draft: {
        ...draftOf('Montek LC Kid', quote),
        medications: [
          {
            brand: 'Montek LC Kid',
            generic_salt: null,
            dose: null,
            frequency: 'OD',
            duration: null,
            route: null,
            instructions: null,
            source_quote: quote,
            confidence: 0.9,
          },
        ],
      },
    });

    expect(out.rx.medications[0]?.brand).toBe('Montair LC');
    expect(out.review[0]?.match).toBeNull();
    expect(out.review[0]?.candidates[0]?.band).toBe('AMBER');
  });
});

describe('alignFormularyBrand', () => {
  it('strips/matches redundant dosage-form words to a unique formulary entry', () => {
    expect(alignFormularyBrand('Ascoril LS syrup', ['Ascoril LS', 'Dolo 650'])).toBe('Ascoril LS');
    expect(alignFormularyBrand('Dolo 650 Tablet', ['Dolo 650'])).toBe('Dolo 650');
    expect(alignFormularyBrand('Ascoril LS', ['Ascoril LS'])).toBeNull();
  });

  it('adds a dosage-form qualifier only when literally spoken directly after the brand in source_quote', () => {
    expect(
      alignFormularyBrand(
        'Lulican',
        ['Lulican cream', 'Dolo 650'],
        'Main Lulican cream likh raha hoon.',
      ),
    ).toBe('Lulican cream');
    expect(
      alignFormularyBrand('Otrivin', ['Otrivin spray'], 'Naak ke liye Otrivin spray use karna.'),
    ).toBe('Otrivin spray');
    expect(
      alignFormularyBrand('Lulican', ['Lulican cream', 'Dolo 650'], 'Lulican raat ko lagana.'),
    ).toBeNull();
    expect(
      alignFormularyBrand('Lulican', ['Lulican cream'], 'Lulican, Betnovate cream lagana.'),
    ).toBeNull();
  });

  it('refuses unspoken form words, strength mismatches, combo suffixes, and ambiguous formulary entries', () => {
    expect(alignFormularyBrand('Ciplox', ['Ciplox drops'], 'Ciplox lena.')).toBeNull();
    expect(
      alignFormularyBrand('Azithral 500', ['Azithral 500 injection'], 'Azithral 500 lena.'),
    ).toBeNull();
    expect(alignFormularyBrand('Azithral', ['Azithral 500'], 'Azithral dena')).toBeNull();
    expect(alignFormularyBrand('Pan', ['Pan-D'], 'Pan D khali pet lena')).toBeNull();
    expect(alignFormularyBrand('Ascoril LS syrup', ['Ascoril LS', 'Ascoril LS Syrup'])).toBeNull();
    expect(
      alignFormularyBrand('Lulican', ['Lulican cream', 'Lulican lotion'], 'Lulican cream lagana'),
    ).toBe('Lulican cream');
  });

  it('postProcess aligns Ascoril LS syrup and spoken Lulican cream to GREEN when in formulary & master', async () => {
    const out = await postProcess({
      transcript: [
        'DOCTOR: Main Lulican cream likh raha hoon, din mein ek baar char hafte tak.',
        'DOCTOR: Ascoril LS syrup lo, 10 ml din mein teen baar paanch din ke liye.',
      ].join('\n'),
      matcher: createListMatcher(['Lulican cream', 'Ascoril LS']),
      formulary: ['Lulican cream', 'Ascoril LS'],
      providerId: 'test',
      draft: {
        chief_complaints: [],
        diagnosis: [],
        investigations: [],
        advice: [],
        prior_meds_mentioned_not_prescribed: [],
        follow_up: null,
        audio_quality: 'ok',
        medications: [
          {
            brand: 'Lulican',
            generic_salt: null,
            dose: null,
            frequency: 'OD',
            duration: { value: 4, unit: 'weeks' },
            route: null,
            instructions: null,
            source_quote: 'Main Lulican cream likh raha hoon, din mein ek baar char hafte tak.',
            confidence: 0.9,
          },
          {
            brand: 'Ascoril LS syrup',
            generic_salt: null,
            dose: '10 ml',
            frequency: 'TDS',
            duration: { value: 5, unit: 'days' },
            route: null,
            instructions: null,
            source_quote: 'Ascoril LS syrup lo, 10 ml din mein teen baar paanch din ke liye.',
            confidence: 0.9,
          },
        ],
      },
    });

    expect(out.rx.medications[0]?.brand).toBe('Lulican cream');
    expect(out.review[0]?.match?.brand).toBe('Lulican cream');
    expect(out.rx.medications[1]?.brand).toBe('Ascoril LS');
    expect(out.review[1]?.match?.brand).toBe('Ascoril LS');
    expect(out.review[1]?.status).toBe('GREEN');
  });

  it('replaces an unspoken unmatched brand with the spoken name for confirmation (Electral → ors)', async () => {
    const quote = 'ORS ka packet ek litre paani mein ghol ke peena hai.';
    const out = await postProcess({
      transcript: `DOCTOR: ${quote}`,
      matcher: createListMatcher(['ORS', 'Dolo 650']),
      formulary: ['ORS', 'Dolo 650'],
      providerId: 'test',
      draft: {
        chief_complaints: [],
        diagnosis: [],
        investigations: [],
        advice: [],
        prior_meds_mentioned_not_prescribed: [],
        follow_up: null,
        audio_quality: 'ok',
        medications: [
          {
            brand: 'Electral',
            generic_salt: null,
            dose: '1 packet',
            frequency: null,
            duration: null,
            route: null,
            instructions: null,
            source_quote: quote,
            confidence: 0.9,
          },
        ],
      },
    });

    expect(out.rx.medications[0]?.brand?.toLowerCase()).toBe('ors');
    expect(out.review[0]?.match).toBeNull();
    expect(out.review[0]?.candidates[0]?.brand).toBe('ORS');
    expect(out.review[0]?.candidates[0]?.band).toBe('AMBER');
  });
});
