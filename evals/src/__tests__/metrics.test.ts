import { describe, expect, it } from 'vitest';
import type { RxDraft, RxDraftDrug } from '@clinic-os/schemas';
import { evaluateGate } from '../gate';
import { scoreCase, summarize } from '../metrics';
import {
  brandKey,
  doseKey,
  doseMatches,
  durationKey,
  freqKey,
  normalizeDurationString,
  normalizeFollowUpString,
  normalizeFrequencyString,
} from '../normalize';
import type { GoldCase } from '../types';

// Synthetic fixture (D-004).
const drug = (over: Partial<RxDraftDrug> = {}): RxDraftDrug => ({
  brand: 'Dolo 650',
  generic_salt: null,
  dose: '1 tablet',
  frequency: 'TDS',
  duration: { value: 3, unit: 'days' },
  route: 'oral',
  instructions: null,
  source_quote: 'Dolo 650 ek goli din mein teen baar, teen din',
  confidence: null,
  ...over,
});
const rx = (medications: RxDraftDrug[]): RxDraft => ({
  chief_complaints: [],
  diagnosis: [],
  investigations: [],
  advice: [],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: null,
  audio_quality: 'ok',
  medications,
});
const UNSPOKEN = drug({
  brand: 'Glycomet',
  dose: null,
  frequency: null,
  duration: null,
  route: null,
  source_quote: 'Glycomet de do',
});
const gold: GoldCase = {
  id: 'c900',
  synthetic: true,
  title: 'fixture',
  specialty: 'gp',
  tags: ['unspoken-dose'],
  transcript: [
    { speaker: 'doctor', text: 'Dolo 650 ek goli din mein teen baar, teen din.' },
    { speaker: 'doctor', text: 'Glycomet de do.' },
  ],
  expected: rx([drug(), UNSPOKEN]),
};

describe('normalisers', () => {
  it('fold formatting only', () => {
    expect(brandKey('Pan-D')).toBe(brandKey('pan d'));
    expect(brandKey('Glycomet GP 2')).toBe(brandKey('Glycomet GP2'));
    expect(doseKey('1 Tab')).toBe('1 tablet');
    expect(doseKey('5ml')).toBe('5 ml');
    expect(freqKey('BD')).toBe(freqKey('1-0-1'));
    expect(freqKey('OD')).not.toBe(freqKey('HS'));
    expect(durationKey({ value: 1, unit: 'weeks' })).toBe(durationKey({ value: 7, unit: 'days' }));
  });

  it('T-032: matches composite dose strings while rejecting conflicting strengths or counts', () => {
    expect(doseMatches('650 mg (1 tablet)', '650 mg')).toBe(true);
    expect(doseMatches('650 mg (1 tablet)', '1 tablet')).toBe(true);
    expect(doseMatches('650 mg (1 tablet)', '650mg (1 tab)')).toBe(true);
    expect(doseMatches('10 ml (2 spoons)', '10 ml')).toBe(true);
    expect(doseMatches('60,000 IU (1 capsule)', '60000 IU')).toBe(true);
    expect(doseMatches('2 drops in each nostril', '2 drops')).toBe(true);
    expect(doseMatches('2 teaspoons (do chammach)', '2 spoons in 1 glass of water')).toBe(true);
    expect(doseMatches('1 effervescent tablet', '1 tablet')).toBe(true);
    expect(doseMatches('1 full tablet', '1 tablet')).toBe(true);
    expect(doseMatches('1 lozenge', '1 tablet')).toBe(true);
    expect(doseMatches('1 teaspoon / 5 ml (ek chammach yaani paanch ml)', '5 ml')).toBe(true);
    expect(
      doseMatches(
        'half cup after each loose motion (prepared as 1 full sachet in 1 liter boiled cooled water)',
        '0.5 cup',
      ),
    ).toBe(true);

    expect(doseMatches('650 mg (1 tablet)', '500 mg')).toBe(false);
    expect(doseMatches('650 mg (1 tablet)', '2 tablets')).toBe(false);
    expect(doseMatches('650 mg (1 tablet)', '500 mg (1 tablet)')).toBe(false);
    expect(doseMatches('650 mg (1 tablet)', '650 mg (2 tablets)')).toBe(false);
    expect(doseMatches('2 drops in each nostril', '1 drop')).toBe(false);
    expect(doseMatches('2 teaspoons (do chammach)', '1 spoon in 1 glass of water')).toBe(false);
    expect(doseMatches('1 effervescent tablet', '2 tablets')).toBe(false);
    expect(doseMatches('1 full tablet', '2 tablets')).toBe(false);
    expect(doseMatches('1 lozenge', '2 tablets')).toBe(false);
    expect(doseMatches('1 teaspoon / 5 ml (ek chammach yaani paanch ml)', '10 ml')).toBe(false);
    expect(
      doseMatches(
        'half cup after each loose motion (prepared as 1 full sachet in 1 liter boiled cooled water)',
        '1 cup',
      ),
    ).toBe(false);
  });

  it('T-032: normalises owner-set frequency, duration, and follow-up strings', () => {
    expect(normalizeFrequencyString('three times a day (subah, dopahar, raat)')).toBe('TDS');
    expect(normalizeFrequencyString('twice daily (subah aur raat)')).toBe('BD');
    expect(normalizeFrequencyString('once daily (morning)')).toBe('OD');
    expect(
      normalizeFrequencyString('once daily at night', {
        sourceQuote: '5 ml roz raat ko sote waqt',
      }),
    ).toBe('HS');
    expect(
      normalizeFrequencyString('once daily at night', {
        sourceQuote: 'ek goli roz raat ko khane ke baad',
      }),
    ).toBe('OD');
    expect(normalizeFrequencyString('every 6 hours SOS (when fever is above 100°F)')).toBe('Q6H');
    expect(normalizeFrequencyString('SOS (at night if fever or body ache is high)')).toBe('SOS');
    expect(normalizeFrequencyString('after every loose motion')).toBe('SOS');
    expect(normalizeFrequencyString('before sleep and before feeding')).toBe('BD');
    expect(normalizeFrequencyString('single dose tonight, repeat once after 2 weeks')).toBe('STAT');

    expect(normalizeDurationString('3 days')).toEqual({ value: 3, unit: 'days' });
    expect(normalizeDurationString('1 month')).toEqual({ value: 1, unit: 'months' });
    expect(normalizeDurationString('until loose motions stop')).toBe('CONTINUE');
    expect(normalizeDurationString('2 doses (2 weeks apart)')).toEqual({
      value: 2,
      unit: 'weeks',
    });

    expect(normalizeFollowUpString('3 days')).toEqual({ after_days: 3, condition: null });
    expect(normalizeFollowUpString('2 weeks (if itching persists)')).toEqual({
      after_days: 14,
      condition: 'if itching persists',
    });
    expect(normalizeFollowUpString('next cycle (if pain worsens)')).toEqual({
      after_days: null,
      condition: 'next cycle (if pain worsens)',
    });
  });
});

describe('scoreCase', () => {
  it('a perfect prediction scores F1 1 with no hallucination', () => {
    const s = summarize([scoreCase(gold, gold.expected)]);
    expect(s.drugF1).toBe(1);
    expect(s.doseHallucinationRate).toBe(0);
    expect(s.nullCorrectness).toBe(1);
    expect(s.quoteVerbatimRate).toBe(1);
  });

  it('a guessed dose for an unspoken medicine is an invented hallucination', () => {
    const pred = rx([drug(), { ...UNSPOKEN, dose: '1 tablet', frequency: 'BD' }]);
    const c = scoreCase(gold, pred);
    expect(c.hallucinatedRows).toBe(1);
    expect(c.doseIssues.map((d) => `${d.kind}:${d.field}`)).toEqual([
      'invented:dose',
      'invented:frequency',
    ]);
    expect(summarize([c]).nullCorrectness).toBeLessThan(1);
  });

  it('a dose different from what was said is a contradicted hallucination', () => {
    const c = scoreCase(gold, rx([drug({ frequency: 'BD' }), UNSPOKEN]));
    expect(c.doseIssues).toEqual([
      { caseId: 'c900', brand: 'Dolo 650', field: 'frequency', kind: 'contradicted' },
    ]);
  });

  it('equivalent spellings are not hallucinations', () => {
    const c = scoreCase(
      gold,
      rx([drug({ dose: '1 Tab', frequency: '1-1-1', brand: 'DOLO-650' }), UNSPOKEN]),
    );
    expect(c.hallucinatedRows).toBe(0);
    expect(c.tp).toBe(2);
  });

  it('an extra medicine with a dose is unprescribed and lowers precision', () => {
    const extra = drug({ brand: 'Crocin Advance', source_quote: null });
    const c = scoreCase(gold, rx([drug(), UNSPOKEN, extra]));
    expect(c.fp).toBe(1);
    expect(c.doseIssues.every((d) => d.kind === 'unprescribed')).toBe(true);
    expect(summarize([c]).drugPrecision).toBeCloseTo(2 / 3);
  });

  it('a missed medicine lowers recall but is not a hallucination', () => {
    const s = summarize([scoreCase(gold, rx([drug()]))]);
    expect(s.drugRecall).toBe(0.5);
    expect(s.doseHallucinationRate).toBe(0);
  });

  it('a paraphrased source_quote is not verbatim', () => {
    const s = summarize([
      scoreCase(gold, rx([drug({ source_quote: 'paracetamol thrice daily' }), UNSPOKEN])),
    ]);
    expect(s.quoteVerbatimRate).toBe(0.5);
  });

  it('output that is not an RxDraft, or has a model-filled salt, is a contract failure', () => {
    const invalid = scoreCase(gold, { medications: 'Dolo' });
    expect(invalid.schemaValid).toBe(false);
    expect(invalid.fn).toBe(2);
    const salted = scoreCase(gold, rx([drug({ generic_salt: 'Paracetamol 650 mg' }), UNSPOKEN]));
    expect(salted.genericSaltViolations).toBe(1);
  });

  it('T-032: enforces 100% flag recall and zero not-prescribed leaks when metadata is supplied', () => {
    const ok = scoreCase(gold, gold.expected, {
      expectedFlags: ['duplicate_salt:paracetamol'],
      alerts: [{ code: 'DUPLICATE_SALT', severity: 'warn', indexes: [0, 1], salt: 'paracetamol' }],
      notPrescribedMentions: ['Zifi 200'],
    });
    expect(ok.matchedFlags).toBe(1);
    expect(ok.notPrescribedLeaks).toBe(0);
    expect(evaluateGate(summarize([ok])).pass).toBe(true);

    const missedFlag = scoreCase(gold, gold.expected, {
      expectedFlags: ['allergy:penicillin'],
      alerts: [],
    });
    const missedSummary = summarize([missedFlag]);
    expect(missedSummary.flagRecall).toBe(0);
    expect(evaluateGate(missedSummary).pass).toBe(false);

    const leaked = scoreCase(
      gold,
      rx([
        drug(),
        UNSPOKEN,
        drug({ brand: 'Zifi 200', dose: null, frequency: null, duration: null }),
      ]),
      { notPrescribedMentions: ['Zifi 200'] },
    );
    expect(leaked.notPrescribedLeaks).toBe(1);
    expect(evaluateGate(summarize([leaked])).pass).toBe(false);
  });
});
