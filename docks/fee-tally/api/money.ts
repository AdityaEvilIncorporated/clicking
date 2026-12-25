/* Turns refusals by the database's rules (db/migrations/0002 and 0003) into API error codes. */

const REFUSALS: Record<string, string> = {
  dk_fee_tally_day_open: 'day_closed',
  dk_fee_tally_day_closes_active_idx: 'day_closed',
  dk_fee_tally_billing_is_off: 'payments_taken_in_billing',
  dk_fee_tally_visit_not_billed: 'visit_paid_in_billing',
  dk_fee_tally_cash_out_not_cancelled: 'already_cancelled',
};

/** The API error code for a refusal by one of the database's rules (0002), or null. */
export function refusalCode(err: unknown): string | null {
  for (let e = err; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    const name = (e as { constraint_name?: unknown }).constraint_name;
    if (typeof name === 'string' && REFUSALS[name]) return REFUSALS[name];
  }
  return null;
}

/** Runs a money write and returns the refusal code instead of throwing it. Nothing is written then. */
export async function orRefusal<T extends { error: string | null }>(
  run: Promise<T>,
): Promise<T | { error: string }> {
  try {
    return await run;
  } catch (err) {
    const error = refusalCode(err);
    if (error) return { error };
    throw err;
  }
}
