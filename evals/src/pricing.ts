import { DEFAULT_INR_PER_USD } from '@clinic-os/station/ai';

// The price list is shared with the API, which counts what a clinic spends (T-095).
export { DEFAULT_INR_PER_USD, geminiPrice, type GeminiPrice } from '@clinic-os/station/ai';

/** The rate for a run. BAKEOFF_INR_PER_USD replaces the default. */
export function inrPerUsdFromEnv(env: Readonly<Record<string, string | undefined>>): number {
  const raw = (env.BAKEOFF_INR_PER_USD ?? '').trim();
  if (raw === '') return DEFAULT_INR_PER_USD;
  const rate = Number(raw);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error('BAKEOFF_INR_PER_USD must be a number above 0');
  }
  return rate;
}
