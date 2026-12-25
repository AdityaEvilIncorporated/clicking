/*
 * A clinic has one of the two billing features, the one in its deal (T-143). What was ticked when
 * the clinic was added only stands in until the deal or plan names one itself.
 */
export const BILLING_PAIR = ['billing', 'fee-tally'] as const;
export const ONBOARD_REASON = 'Initial onboard selection';

const isBilling = (id: string) => (BILLING_PAIR as readonly string[]).includes(id);

/** The features to switch on by hand for a new clinic whose plan offers `inPlan`. */
export function startingSwitches(starting: string[], inPlan: string[]): string[] {
  return inPlan.some(isBilling) ? starting.filter((id) => !isBilling(id)) : starting;
}
