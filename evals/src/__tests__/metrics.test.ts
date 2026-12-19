import { describe, expect, it } from 'vitest';
import type { RxDraft, RxDraftDrug } from '@clinic-os/schemas';
import { scoreCase, summarize } from '../metrics';
import { brandKey, doseKey, durationKey, freqKey } from '../normalize';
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
});
