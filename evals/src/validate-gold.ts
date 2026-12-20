import { brandKey } from './normalize';
import { isVerbatim } from './metrics';
import type { CaseTag, Formulary, GoldCase } from './types';

/*
 * Checks the gold set itself before any model is scored. A bad gold case would make
 * the gate meaningless, so these are hard failures.
 */

export const EXPECTED_CASE_COUNT = 56;

/** Tags the set must cover (T-007 acceptance: tricky cases). */
export const REQUIRED_TAGS: readonly CaseTag[] = [
  'unspoken-dose',
  'prior-meds',
  'brand-mishearing',
  'fdc-duplicate',
  'change-of-mind',
  'relative-suggests',
];

export function validateGold(cases: readonly GoldCase[], formulary: Formulary): string[] {
  const errors: string[] = [];
  const brands = new Set(formulary.brands.map(brandKey));

  if (cases.length !== EXPECTED_CASE_COUNT) {
    errors.push(`expected ${EXPECTED_CASE_COUNT} cases, found ${cases.length}`);
  }
  const ids = new Set<string>();
  for (const c of cases) {
    if (ids.has(c.id)) errors.push(`${c.id}: duplicate id`);
    ids.add(c.id);
    const e = (msg: string): void => {
      errors.push(`${c.id}: ${msg}`);
    };
    const doctorTurns = c.transcript.filter((t) => t.speaker === 'doctor');
    const rx = c.expected;

    rx.medications.forEach((m, i) => {
      const at = `medications[${i}]`;
      if (m.generic_salt !== null) e(`${at}.generic_salt must be null (D-007)`);
      if (m.confidence !== null) e(`${at}.confidence must be null in gold`);
      if (m.brand === null) e(`${at}.brand is required in gold`);
      else if (!brands.has(brandKey(m.brand)))
        e(`${at}.brand "${m.brand}" is not in formulary.json`);
      if (m.source_quote === null) e(`${at}.source_quote is required in gold`);
      else if (!isVerbatim(m.source_quote, doctorTurns)) {
        e(`${at}.source_quote is not verbatim from a doctor turn`);
      }
    });

    const quoted: [string, string | null][] = [
      ...rx.chief_complaints.map((x, i): [string, string | null] => [
        `chief_complaints[${i}]`,
        x.source_quote,
      ]),
      ...rx.diagnosis.map((x, i): [string, string | null] => [`diagnosis[${i}]`, x.source_quote]),
      ...rx.investigations.map((x, i): [string, string | null] => [
        `investigations[${i}]`,
        x.source_quote,
      ]),
      ...rx.advice.map((x, i): [string, string | null] => [`advice[${i}]`, x.source_quote]),
      ...rx.prior_meds_mentioned_not_prescribed.map((x, i): [string, string | null] => [
        `prior_meds_mentioned_not_prescribed[${i}]`,
        x.source_quote,
      ]),
      ['follow_up', rx.follow_up?.source_quote ?? null],
    ];
    for (const [at, q] of quoted) {
      if (q !== null && !isVerbatim(q, c.transcript)) e(`${at}.source_quote is not verbatim`);
    }

    const hasNullDose = rx.medications.some(
      (m) => m.dose === null || m.frequency === null || m.duration === null,
    );
    if (c.tags.includes('unspoken-dose') && !hasNullDose) {
      e('tagged unspoken-dose but no medicine has a null dose, frequency or duration');
    }
    if (!c.tags.includes('unspoken-dose') && hasNullDose) {
      e('a medicine has a null dose, frequency or duration; tag the case unspoken-dose');
    }
    if (c.tags.includes('prior-meds') && rx.prior_meds_mentioned_not_prescribed.length === 0) {
      e('tagged prior-meds but prior_meds_mentioned_not_prescribed is empty');
    }
    if (c.tags.includes('advice-only') && rx.medications.length > 0) {
      e('tagged advice-only but has medications');
    }
  }

  for (const tag of REQUIRED_TAGS) {
    if (!cases.some((c) => c.tags.includes(tag))) errors.push(`no case covers required tag ${tag}`);
  }
  return errors;
}
