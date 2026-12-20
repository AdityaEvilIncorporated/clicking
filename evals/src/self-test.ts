import type { RxDraft } from '@clinic-os/schemas';
import { MockAdapter } from './adapters/mock';
import { mockPipelineAdapter } from './adapters/pipeline';
import { runEval } from './run';
import type { Formulary, GoldCase } from './types';

/*
 * Proves the gate is not vacuous: it must pass a clean echo of the gold set, and fail
 * when a hallucinated dose or a low-recall model is planted. Runs before every eval.
 */

export interface SelfTestCheck {
  name: string;
  ok: boolean;
  detail: string;
}

/** Gold outputs with one unspoken dose filled in (the model "guessed" a standard dose). */
export function plantInventedDose(cases: readonly GoldCase[]): Map<string, RxDraft> {
  for (const c of cases) {
    const i = c.expected.medications.findIndex((m) => m.dose === null);
    if (i < 0) continue;
    const rx = structuredClone(c.expected);
    const med = rx.medications[i];
    if (med) med.dose = '1 tablet';
    return new Map([[c.id, rx]]);
  }
  throw new Error('self-test: no gold medicine with a null dose to plant into');
}

/** Gold outputs where a medicine the patient mentioned is prescribed with a dose. */
export function plantUnprescribedDrug(cases: readonly GoldCase[]): Map<string, RxDraft> {
  for (const c of cases) {
    const prior = c.expected.prior_meds_mentioned_not_prescribed[0];
    if (!prior) continue;
    const rx = structuredClone(c.expected);
    rx.medications.push({
      brand: prior.name,
      generic_salt: null,
      dose: '1 tablet',
      frequency: 'BD',
      duration: { value: 5, unit: 'days' },
      route: 'oral',
      instructions: null,
      source_quote: prior.source_quote,
      confidence: null,
    });
    return new Map([[c.id, rx]]);
  }
  throw new Error('self-test: no prior medicine to plant');
}

/** Gold outputs with every medicine dropped from enough cases to lose ≥ 20% recall (F1 ≈ 0.89). */
export function plantLowRecall(cases: readonly GoldCase[]): Map<string, RxDraft> {
  const total = cases.reduce((n, c) => n + c.expected.medications.length, 0);
  const out = new Map<string, RxDraft>();
  let removed = 0;
  for (const c of cases) {
    if (removed >= total * 0.2) break;
    if (c.expected.medications.length === 0) continue;
    removed += c.expected.medications.length;
    out.set(c.id, { ...structuredClone(c.expected), medications: [] });
  }
  return out;
}

export async function runSelfTest(
  cases: readonly GoldCase[],
  formulary: Formulary,
): Promise<SelfTestCheck[]> {
  const checks: SelfTestCheck[] = [];

  const control = await runEval(new MockAdapter(cases, new Map(), 'gold-echo'), cases, formulary);
  checks.push({
    name: 'gold echo passes',
    ok: control.gate.pass && control.summary.drugF1 === 1,
    detail: control.gate.failures.join('; ') || 'F1 100%, 0 hallucinated rows',
  });

  const planted: [string, Map<string, RxDraft>, string][] = [
    ['planted invented dose fails', plantInventedDose(cases), 'dose hallucination'],
    [
      'planted unprescribed drug with dose fails',
      plantUnprescribedDrug(cases),
      'dose hallucination',
    ],
    ['planted low recall (F1 < 92%) fails', plantLowRecall(cases), 'drug F1'],
  ];
  for (const [name, outputs, expectFailure] of planted) {
    const r = await runEval(new MockAdapter(cases, outputs, name), cases, formulary);
    const hit = r.gate.failures.find((f) => f.startsWith(expectFailure));
    checks.push({
      name,
      ok: !r.gate.pass && hit !== undefined,
      detail: hit ?? `gate did not report "${expectFailure}" (pass=${String(r.gate.pass)})`,
    });
  }

  // The same planted defects through the scribe pipeline (T-021): its deterministic steps must
  // remove them, so the gate passes with 0 hallucinated rows.
  const fixed: [string, Map<string, RxDraft>][] = [
    ['pipeline nulls the planted invented dose', plantInventedDose(cases)],
    ['pipeline keeps the patient-mentioned drug out', plantUnprescribedDrug(cases)],
  ];
  for (const [name, outputs] of fixed) {
    const r = await runEval(
      mockPipelineAdapter(cases, formulary.brands, outputs, name),
      cases,
      formulary,
    );
    checks.push({
      name,
      ok: r.gate.pass && r.summary.hallucinatedRows === 0,
      detail: r.gate.failures.join('; ') || '0 hallucinated rows, gate passes',
    });
  }
  return checks;
}
