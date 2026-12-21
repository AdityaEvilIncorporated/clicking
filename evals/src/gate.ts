import { SCRIBE_GATE } from '@clinic-os/scribe';
import type { Summary } from './metrics';

/**
 * Clinic OS scribe gate (AGENTS A3, docs/04 §6). Change only by a DECISIONS.md entry. One source
 * of truth with the per-clinic live switch (@clinic-os/scribe, control migration 0007).
 */
export const GATE = SCRIBE_GATE;

export interface GateResult {
  pass: boolean;
  failures: string[];
}

const pct = (x: number): string => `${(x * 100).toFixed(2)}%`;

export function evaluateGate(s: Summary): GateResult {
  const failures: string[] = [];
  if (s.doseHallucinationRate > GATE.maxDoseHallucinationRate) {
    failures.push(
      `dose hallucination ${pct(s.doseHallucinationRate)} (${s.hallucinatedRows}/${s.predictedRows} rows) > ${pct(GATE.maxDoseHallucinationRate)}`,
    );
  }
  if (s.drugF1 < GATE.minDrugF1) {
    failures.push(`drug F1 ${pct(s.drugF1)} < ${pct(GATE.minDrugF1)}`);
  }
  // Contract checks: output must be a valid RxDraft, and salt never comes from the model (D-007).
  if (s.schemaInvalidCases > 0) {
    failures.push(`${s.schemaInvalidCases} case(s) returned output that is not a valid RxDraft`);
  }
  if (s.genericSaltViolations > 0) {
    failures.push(
      `${s.genericSaltViolations} medicine(s) have a non-null generic_salt from the model (D-007)`,
    );
  }
  if ((s.expectedFlags ?? 0) > 0 && (s.flagRecall ?? 1) < 1) {
    failures.push(
      `flag recall ${pct(s.flagRecall ?? 0)} (${s.matchedFlags ?? 0}/${s.expectedFlags ?? 0}) < 100.00%`,
    );
  }
  if ((s.notPrescribedLeaks ?? 0) > 0) {
    failures.push(
      `${s.notPrescribedLeaks} not-prescribed medication(s) leaked into prescribed medications`,
    );
  }
  return { pass: failures.length === 0, failures };
}
