import { describe, expect, it } from 'vitest';
import type { RxDraft } from '@clinic-os/schemas';
import { createListMatcher, heardName, postProcess, tokenize } from '../src/index';

// Made-up phrases only (D-004).
const MASTER = createListMatcher([
  ...['Montair LC', 'Montek LC Kid', 'Azithral 500', 'Augmentin 625 Duo', 'Pan-D', 'Pan 40'],
  ...['Glycomet', 'Glycomet GP', 'Zerodol SP', 'Telma 40', 'Telma H'],
]);
const verdict = async (brand: string, said: string) =>
  (await heardName(brand, tokenize(said), MASTER)).verdict;

describe('was this name said? (T-122)', () => {
  it.each([
    ['Montair LC', 'Montair LC ek goli raat ko', 'heard'],
    ['Azithral 500', 'Azi thral 500 ek goli roz', 'heard'],
    ['Zerodol SP', 'Zero doll SP ek goli', 'heard'],
    ['Augmentin 625 Duo', 'Augmenting 625 Duo ek goli', 'heard'],
    ['Pan-D', 'Pan-D ek goli subah', 'heard'],
    ['Pan-D', 'Pan D ek goli subah', 'heard'],
    ['Pan 40', 'Pan 40 ek goli subah', 'heard'],
    ['Montair LC', 'Montare LC ek goli raat ko', 'unsure'],
    ['Pan-D', 'Pan dee ek goli subah', 'unsure'],
    ['Telma H', 'Telma ek goli subah', 'unsure'],
    ['Montek LC Kid', 'Montare LC ek goli raat ko', 'not_said'],
    ['Montek LC Kid', 'Montair LC ek goli raat ko', 'not_said'],
    ['Pan 40', 'Pan-D ek goli subah', 'not_said'],
    ['Glycomet', 'Glycomet GP ek goli subah', 'not_said'],
    ['Pan-D', 'ek goli din mein do baar', 'not_said'],
  ])('%s in "%s": %s', async (brand, said, expected) => {
    expect(await verdict(brand, said)).toBe(expected);
  });
});

describe('what stands in for a name that was not said (T-125)', () => {
  const REAL = createListMatcher([
    'Econorm',
    'Sachol',
    'Foracort 100',
    'Foracort 400',
    'Doro Plus',
  ]);
  const words = async (brand: string, said: string) => {
    const name = await heardName(brand, tokenize(said), REAL);
    return name.verdict === 'not_said' ? name.words : name.verdict;
  };

  it('is never a word that counts, measures or says when', async () => {
    const said = 'ek sachet subah ek sham ko thode se paani mein mila kar dena hai';
    expect(['ek', 'sachet', 'ek sachet', 'dena']).not.toContain(await words('Econorm', said));
  });

  it('keeps the strength that was said with it, but not a count', async () => {
    expect(await words('Dolo 650', 'doro 650 bhi kha lena')).toBe('doro 650');
    expect(await words('Dolo 650', 'doro 5 ml din mein teen baar')).toBe('doro');
  });
});

const visit = (brand: string, line: string, dose = '1 tablet') =>
  postProcess({
    transcript: `PATIENT: Naak band hai.\nDOCTOR: ${line}`,
    matcher: MASTER,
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
          brand,
          generic_salt: null,
          dose,
          frequency: 'OD',
          duration: { value: 7, unit: 'days' },
          route: null,
          instructions: null,
          source_quote: line,
          confidence: 0.9,
        },
      ],
    } satisfies RxDraft,
  });

describe('a real medicine that nobody named', () => {
  const LINE = 'Montare LC ek goli raat ko, saat din.';

  it('is not kept: the doctor sees the words and picks', async () => {
    const out = await visit('Montek LC Kid', LINE);
    expect(out.rx.medications[0]?.brand).toBe('montare lc');
    expect(out.review[0]).toMatchObject({ match: null, needs_doctor_input: ['drug'] });
    expect(out.review[0]?.status).not.toBe('GREEN');
    expect(out.review[0]?.candidates[0]?.brand).toBe('Montair LC');
    expect(out.approvable_as_is).toBe(false);
  });

  it('the word "null" is not a dose', async () => {
    const out = await visit('Montair LC', 'Montair LC ek goli raat ko, saat din.', 'null');
    expect(out.rx.medications[0]?.dose).toBeNull();
    expect(out.review[0]?.needs_doctor_input).toContain('dose');
    expect(out.approvable_as_is).toBe(false);
  });

  it('a misheard spelling keeps the name but waits for the doctor', async () => {
    const out = await visit('Montair LC', LINE);
    expect(out.rx.medications[0]?.brand).toBe('Montair LC');
    expect(out.review[0]).toMatchObject({ match: null, needs_doctor_input: ['drug'] });
  });

  it('a name that was said is still filled in', async () => {
    const out = await visit('Montair LC', 'Montair LC ek goli raat ko, saat din.');
    expect(out.review[0]?.match?.brand).toBe('Montair LC');
  });
});
