import { describe, expect, it } from 'vitest';
import type { RxDraftDrug } from '@clinic-os/schemas';
import {
  checkSupport,
  doseSupported,
  durationSupported,
  exactFrequency,
  frequencySupported,
  groundQuote,
  numbersInTokens,
  parseTranscript,
  plainDose,
  renderTranscript,
  stripBrandNumbers,
  tokenize,
  baseKey,
  createListMatcher,
  trigramSimilarity,
  scribeGateDecision,
  drugF1,
  type EvalRunMetrics,
} from '../src/index';

// Synthetic phrases only (D-004): invented consultations, no real patients.

const ev = (text: string): string[] => tokenize(text);
const nums = (text: string): number[] => [...numbersInTokens(tokenize(text))].sort((a, b) => a - b);

describe('spoken numbers', () => {
  it('reads digits, Hinglish and English number words', () => {
    expect(nums('Dolo 650 ek goli teen din')).toEqual([1, 3, 650]);
    expect(nums('paanch ml din mein do baar')).toEqual([2, 5]);
    expect(nums('aadhi goli, one tablet, twelve days')).toEqual([0.5, 1, 12]);
  });

  it('reads a spoken strength ("six fifty" → 650) and two-part strengths', () => {
    expect(nums('Dolo six fifty')).toContain(650);
    expect(nums('Janumet 50/500')).toEqual(expect.arrayContaining([50, 500]));
  });

  it('does not read the verb "do" (give) as 2', () => {
    expect(nums('Metformin de do')).toEqual([]);
    expect(nums('likh do')).toEqual([]);
    expect(nums('Glycomet GP do')).toEqual([2]);
  });
});

describe('names that sound like a number (T-125)', () => {
  it('"Sat Isabgol" is not a spoken 7', () => {
    const said = ev('Sat Isabgol 2 chammach raat ko din mein ek baar');
    expect(numbersInTokens(said)).toEqual(new Set([1, 2]));
    expect(durationSupported({ value: 7, unit: 'days' }, said)).toBe(false);
    expect(doseSupported('7 spoons', said)).toBe(false);
    expect(doseSupported('2 spoons', said)).toBe(true);
  });

  it.each(['Acipro Tin ek goli', 'Acipro Tin din mein ek baar', 'ATH-MR ek goli raat ko'])(
    '"%s" holds no 3 or 8',
    (said) => expect(nums(said)).toEqual([1]),
  );

  it('they still count before a unit of time', () => {
    expect(nums('sat din tak')).toEqual([7]);
    expect(nums('din mein tin baar')).toEqual([3]);
    expect(nums('ath hafte')).toEqual([8]);
  });
});

describe('transcript parsing', () => {
  it('labels turns and never guesses the doctor', () => {
    const lines = parseTranscript('DOCTOR: Dolo 650\nPATIENT: Crocin liya tha\nsomeone: hello\n\n');
    expect(lines.map((l) => l.speaker)).toEqual(['doctor', 'patient', 'unknown']);
  });

  it('renders turns back to labelled text', () => {
    expect(renderTranscript([{ speaker: 'relative', text: 'Haan' }])).toBe('RELATIVE: Haan');
  });
});

describe('step 1: source_quote grounding', () => {
  const lines = parseTranscript(
    [
      'PATIENT: Kal raat Crocin liya tha',
      'DOCTOR: Azithral 500 ek goli roz ek baar, teen din.',
    ].join('\n'),
  );

  it('a verbatim quote is grounded on the doctor line, evidence = its words', () => {
    const g = groundQuote('Azithral 500 ek goli roz ek baar, teen din', lines);
    expect(g.grounded).toBe(true);
    expect(g.overlap).toBe(1);
    expect(g.speaker).toBe('doctor');
    expect(g.line).toBe(1);
  });

  it('a quote with < 70% overlap is UNGROUNDED', () => {
    const g = groundQuote('Pan 40 khali pet subah do hafte', lines);
    expect(g.grounded).toBe(false);
    expect(g.overlap).toBeLessThan(0.7);
  });

  it('a null quote is ungrounded', () => {
    expect(groundQuote(null, lines).grounded).toBe(false);
  });

  it('a number the model inserted into its own quote is not evidence', () => {
    // 5 of 6 words match (83%), but "500" is not in the transcript line.
    const l = parseTranscript('DOCTOR: Metformin de do roz subah');
    const g = groundQuote('Metformin 500 de do roz subah', l);
    expect(g.grounded).toBe(true);
    expect(g.evidence).not.toContain('500');
  });

  it('ties go to the non-doctor line', () => {
    const l = parseTranscript('DOCTOR: Crocin\nPATIENT: Crocin');
    expect(groundQuote('Crocin', l).speaker).toBe('patient');
  });

  it('requires a contiguous token window (small gap allowed) so a multi-drug line cannot cross-credit numbers', () => {
    const multi = parseTranscript(
      'DOCTOR: Metformin de do, aur Dolo 650 ek goli din mein teen baar paanch din.',
    );
    // "Metformin 650" tries to credit Dolo's strength to Metformin across 4 intervening tokens.
    const cross = groundQuote('Metformin 650', multi);
    expect(cross.grounded).toBe(false);
    expect(cross.evidence).not.toEqual(['metformin', '650']);

    // Even when 3 of 4 words match Metformin, 650 across the gap is excluded from evidence.
    const tailCross = groundQuote('Metformin de do 650', multi);
    expect(tailCross.evidence).toEqual(['metformin', 'de', 'do']);
    expect(tailCross.evidence).not.toContain('650');

    // A 1-token filler gap inside one drug's phrase still grounds cleanly.
    const filler = parseTranscript('DOCTOR: Dolo 650 haan ek goli din mein teen baar');
    const g = groundQuote('Dolo 650 ek goli din mein teen baar', filler);
    expect(g.grounded).toBe(true);
    expect(g.evidence).toContain('650');
  });
});

describe('step 2: numbers must be said (planted invented dose → null)', () => {
  const base: RxDraftDrug = {
    brand: 'Metformin',
    generic_salt: null,
    dose: null,
    frequency: null,
    duration: null,
    route: null,
    instructions: null,
    source_quote: 'Metformin de do',
    confidence: null,
  };
  const never = (): boolean => false;

  it('PLANTED invented dose, frequency, duration and strength all become null', () => {
    const planted: RxDraftDrug = {
      ...base,
      brand: 'Metformin 500',
      dose: '1 tablet',
      frequency: 'BD',
      duration: { value: 30, unit: 'days' },
    };
    const r = checkSupport(planted, ev('Metformin de do'), never);
    expect(r.med.dose).toBeNull();
    expect(r.med.frequency).toBeNull();
    expect(r.med.duration).toBeNull();
    expect(r.med.brand).toBe('Metformin');
    expect(r.removed).toEqual(['strength', 'dose', 'frequency', 'duration']);
  });

  it('keeps values the doctor said', () => {
    const said: RxDraftDrug = {
      ...base,
      brand: 'Azithral 500',
      dose: '1 tablet',
      frequency: 'OD',
      duration: { value: 3, unit: 'days' },
    };
    const r = checkSupport(said, ev('Azithral 500 ek goli roz ek baar, teen din'), never);
    expect(r.removed).toEqual([]);
    expect(r.med).toEqual(said);
  });

  it('a brand strength may come from a single-strength master record', () => {
    const r = checkSupport({ ...base, brand: 'Dolo 650' }, ev('Dolo dete hain'), (n) => n === 650);
    expect(r.med.brand).toBe('Dolo 650');
    expect(r.removed).toEqual([]);
  });

  it('an ungrounded row (no evidence) loses every number-bearing field', () => {
    const r = checkSupport(
      { ...base, dose: '5 ml', frequency: 'TDS', duration: 'CONTINUE' },
      [],
      never,
    );
    expect(r.removed).toEqual(['dose', 'frequency', 'duration']);
  });

  it('nulls instructions and route when they carry unsupported numbers (e.g. "500 mg BD" while dose is null)', () => {
    const r = checkSupport(
      {
        ...base,
        dose: null,
        route: 'oral 2' as RxDraftDrug['route'],
        instructions: '500 mg BD',
      },
      ev('Metformin de do'),
      never,
    );
    expect(r.med.dose).toBeNull();
    expect(r.med.route).toBeNull();
    expect(r.med.instructions).toBeNull();
    expect(r.removed).toEqual(['route', 'instructions']);

    const ok = checkSupport(
      { ...base, instructions: 'after food, max 2 a day' },
      ev('Metformin ek goli khane ke baad, din mein do se zyada nahi'),
      never,
    );
    expect(ok.med.instructions).toBe('after food, max 2 a day');
  });

  it('frequency cues per code', () => {
    expect(frequencySupported('TDS', ev('din mein teen baar'))).toBe(true);
    expect(frequencySupported('BD', ev('subah shaam'))).toBe(true);
    expect(frequencySupported('BD', ev('din mein do baar'))).toBe(true);
    expect(frequencySupported('HS', ev('raat ko sone se pehle'))).toBe(true);
    // "raat" alone supports OD (once at night), NOT HS (bedtime).
    expect(frequencySupported('OD', ev('raat ko'))).toBe(true);
    expect(frequencySupported('HS', ev('raat ko'))).toBe(false);
  });

  it('times of day back the code and the pattern they add up to, and no other', () => {
    const three = ev('ek goli subah, dopahar aur raat, teen din ke liye');
    expect(frequencySupported('TDS', three)).toBe(true);
    expect(frequencySupported('1-1-1', three)).toBe(true);
    expect(frequencySupported('BD', three)).toBe(false);
    expect(frequencySupported('OD', three)).toBe(false);
    const two = ev('ek goli subah ek raat ko');
    expect(frequencySupported('1-0-1', two)).toBe(true);
    expect(frequencySupported('1-1-1', two)).toBe(false);
    expect(frequencySupported('1-1-0', two)).toBe(false);
    expect(frequencySupported('2-0-2', two)).toBe(false);
    expect(frequencySupported('1-0-2', ev('ek goli subah, do raat ko'))).toBe(false);
    expect(frequencySupported('OD', two)).toBe(false);
    // One of the two, not both.
    expect(frequencySupported('OD', ev('dopahar mein ya raat mein'))).toBe(true);
    expect(frequencySupported('BD', ev('dopahar mein ya raat mein'))).toBe(false);
  });

  it('a code that says another number than the doctor is not backed', () => {
    expect(frequencySupported('OD', ev('roz do baar'))).toBe(false);
    expect(frequencySupported('TDS', ev('subah, dopahar, raat, matlab do baar'))).toBe(false);
    expect(frequencySupported('BD', ev('din mein teen baar'))).toBe(false);
    expect(frequencySupported('OD', ev('din mein ek baar, dopahar ya raat'))).toBe(true);
    expect(frequencySupported('TDS', ev('din mein teen baar, zarurat ho toh'))).toBe(false);
    expect(frequencySupported('SOS', ev('zarurat ho toh, din mein teen baar'))).toBe(true);
  });

  it('the most that is allowed, a weekly dose and a single dose are not a daily code', () => {
    const most = ev('bukhar aaye toh ek goli, din mein zyada se zyada teen baar');
    expect(frequencySupported('TDS', most)).toBe(false);
    expect(frequencySupported('OD', ev('hafte mein sirf ek baar'))).toBe(false);
    expect(frequencySupported('WEEKLY', ev('hafte mein sirf ek baar'))).toBe(true);
    expect(frequencySupported('OD', ev('aaj raat ko ek goli, sirf ek baar'))).toBe(false);
    expect(frequencySupported('OD', ev('din mein sirf ek baar'))).toBe(true);
  });

  it('knows the other spellings of the times of day', () => {
    expect(frequencySupported('BD', ev('ek sachet subha ek sham ko'))).toBe(true);
    expect(frequencySupported('1-0-1', ev('ek goli subhe, ek rat ko'))).toBe(true);
    expect(frequencySupported('BD', ev('subah aur shaam, paani ya dahi mein'))).toBe(true);
  });

  it('once a day at bedtime is HS', () => {
    expect(exactFrequency('OD', ev('roz raat ko sote waqt'))).toBe('HS');
    expect(exactFrequency('OD', ev('subah ek, sone se pehle'))).toBe('OD');
    expect(exactFrequency('BD', ev('sote waqt'))).toBe('BD');
    expect(frequencySupported('SOS', ev('bukhar ho to zarurat pe'))).toBe(true);
    expect(frequencySupported('Q8H', ev('har 8 ghante'))).toBe(true);
    expect(frequencySupported('TDS', ev('Dolo dena'))).toBe(false);
    expect(frequencySupported('1-0-1', ev('one zero one'))).toBe(true);
    expect(frequencySupported('1-0-1', ev('subah ek'))).toBe(false);
    expect(frequencySupported('NOT_A_CODE', ev('roz'))).toBe(false);
  });

  it('duration needs the number and the unit; CONTINUE needs a continue cue', () => {
    expect(durationSupported({ value: 5, unit: 'days' }, ev('paanch din'))).toBe(true);
    expect(durationSupported({ value: 5, unit: 'weeks' }, ev('paanch din'))).toBe(false);
    expect(durationSupported({ value: 2, unit: 'weeks' }, ev('do hafte'))).toBe(true);
    expect(durationSupported('CONTINUE', ev('Telma 40 continue karo'))).toBe(true);
    expect(durationSupported('CONTINUE', ev('Telma 40'))).toBe(false);
  });

  it('dose numbers, words and fractions', () => {
    expect(doseSupported('1/2 tablet', ev('aadhi goli'))).toBe(true);
    expect(doseSupported('half tablet', ev('aadhi goli'))).toBe(true);
    expect(doseSupported('2 tablets', ev('Metformin de do'))).toBe(false);
    expect(doseSupported('thin layer', ev('lagao'))).toBe(true);
  });

  it('strips only the unsupported numbers from a brand', () => {
    expect(stripBrandNumbers('Metformin 500 mg', [500])).toBe('Metformin');
    expect(stripBrandNumbers('Glycomet GP2', [2])).toBe('Glycomet GP');
    expect(stripBrandNumbers('Janumet 50/500', [500])).toBe('Janumet 50');
  });
});

describe('step 3 port: list matcher (evals)', () => {
  const m = createListMatcher(['Dolo 650', 'Calpol 250', 'Calpol 500', 'Pan-D', 'Pan 40']);

  it('exact brand with agreeing strength is GREEN', async () => {
    const [best] = await m.match('Dolo 650', 3);
    expect(best?.drug.brand).toBe('Dolo 650');
    expect(best?.band).toBe('GREEN');
  });

  it('a brand without strength that has several strengths is not GREEN', async () => {
    const r = await m.match('Calpol', 3);
    expect(r.map((c) => c.drug.brand)).toEqual(['Calpol 250', 'Calpol 500']);
    expect(r.every((c) => c.band !== 'GREEN')).toBe(true);
  });

  it('is deterministic and ignores form words', async () => {
    expect(baseKey('Tab. Pan-D 40 mg')).toBe('pand');
    expect(await m.match('Tab Pan-D', 3)).toEqual(await m.match('Tab Pan-D', 3));
    expect(trigramSimilarity('dolo', 'dholo')).toBeGreaterThan(0.3);
    expect(await m.match('', 3)).toEqual([]);
  });
});

describe('scribe gate decision (pure, mirrors the SQL trigger)', () => {
  const pass: EvalRunMetrics = {
    dataset: 'owner_clips',
    provider: 'vertex',
    aiMode: 'vertex_mumbai',
    cases: 30,
    tp: 60,
    fp: 2,
    fn: 3,
    predictedRows: 62,
    hallucinatedRows: 0,
    reportSha256: 'a'.repeat(64),
  };

  it('passes at 0% hallucinated doses and F1 ≥ 92%', () => {
    expect(scribeGateDecision(pass)).toMatchObject({ allowed: true, reason: 'ok' });
  });

  it('fails without a run, on synthetic data, mock/non-India, missing hash, any hallucination, low F1', () => {
    expect(scribeGateDecision(null).reason).toBe('no_eval_run');
    expect(scribeGateDecision({ ...pass, dataset: 'synthetic_gold' }).reason).toBe(
      'not_owner_clips',
    );
    expect(scribeGateDecision({ ...pass, provider: 'mock' }).reason).toBe('provider_not_allowed');
    expect(scribeGateDecision({ ...pass, aiMode: 'dev_synthetic' }).reason).toBe(
      'provider_not_allowed',
    );
    expect(scribeGateDecision({ ...pass, reportSha256: null }).reason).toBe('missing_report_hash');
    expect(scribeGateDecision({ ...pass, hallucinatedRows: 1 }).reason).toBe('hallucinated_doses');
    expect(scribeGateDecision({ ...pass, tp: 40, fn: 20 }).reason).toBe('drug_f1_below_gate');
  });

  it('F1 boundary: exactly 92% passes', () => {
    // 2·46 / (2·46 + 8) = 0.92
    expect(drugF1(46, 4, 4)).toBeCloseTo(0.92, 10);
    expect(scribeGateDecision({ ...pass, tp: 46, fp: 4, fn: 4 }).allowed).toBe(true);
    expect(drugF1(0, 0, 0)).toBe(1);
  });
});

describe('doses in plain form (T-122)', () => {
  it.each([
    ['1 goli', '1 tablet'],
    ['ek goli', '1 tablet'],
    ['do goli', '2 tablets'],
    ['aadhi goli', '0.5 tablet'],
    ['two tablets', '2 tablets'],
    ['ek chammach', '1 spoon'],
    ['1 tablet', '1 tablet'],
    ['1/2 tablet', '1/2 tablet'],
    ['5ml', '5ml'],
    ['500 mg', '500 mg'],
    ['thoda thoda', 'thoda thoda'],
    ['ek do goli', 'ek do goli'],
    ['1 goli (650 mg)', '1 goli (650 mg)'],
  ])('%s → %s', (said, plain) => {
    expect(plainDose(said)).toBe(plain);
  });

  it('a made-up "do goli" is taken out like any other number', () => {
    expect(doseSupported('do goli', ev('Dolo 650 din mein teen baar'))).toBe(false);
    expect(doseSupported('do goli', ev('Dolo 650 do goli din mein teen baar'))).toBe(true);
  });

  it('rejects scheduled TDS/BD on upper-bound "tak" / "up to" caps while allowing SOS (T-125)', () => {
    const cap = ev('ek goli jab dard zyada ho, din mein do ya teen baar tak le sakti ho');
    expect(frequencySupported('TDS', cap)).toBe(false);
    expect(frequencySupported('BD', cap)).toBe(false);
    expect(frequencySupported('SOS', cap)).toBe(true);
    expect(frequencySupported('TDS', ev('take up to 3 times a day when needed'))).toBe(false);
  });
});
