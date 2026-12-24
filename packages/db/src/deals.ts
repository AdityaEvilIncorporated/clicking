// Each clinic's own deal (D-034, T-094). A plan is only a template that is copied into one.
import { and, desc, inArray, lte, sql } from 'drizzle-orm';
import type { Tx } from './client';
import { clinicDeals } from './schema/control';

export type ClinicDeal = typeof clinicDeals.$inferSelect;

export const MONTHS_IN_PERIOD = { monthly: 1, quarterly: 3, yearly: 12 } as const;

/** Today in India, YYYY-MM-DD. */
export function istToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** What the clinic pays each billing period today: amount and add-ons, less a running discount. */
export function dealPeriodPaise(deal: ClinicDeal, today: string = istToday()): number {
  const addons = Object.values(deal.features).reduce(
    (sum, f) => sum + (f.addon_price_paise ?? 0),
    0,
  );
  const discounted = deal.discount_ends_on !== null && today <= deal.discount_ends_on;
  return deal.amount_paise + addons - (discounted ? deal.discount_paise : 0);
}

/** The same as an amount per month, rounded to a whole paisa. For totals, not for bills. */
export function dealMonthlyPaise(deal: ClinicDeal, today?: string): number {
  return Math.round(dealPeriodPaise(deal, today) / MONTHS_IN_PERIOD[deal.billing_period]);
}

/** The deal in force per clinic: the newest version that has started. Row security applies. */
export async function currentDeals(
  tx: Tx,
  clinicIds?: readonly string[],
): Promise<Map<string, ClinicDeal>> {
  const started = lte(clinicDeals.effective_from, sql`now()`);
  const rows = await tx
    .selectDistinctOn([clinicDeals.clinic_id])
    .from(clinicDeals)
    .where(clinicIds ? and(started, inArray(clinicDeals.clinic_id, [...clinicIds])) : started)
    .orderBy(clinicDeals.clinic_id, desc(clinicDeals.version));
  return new Map(rows.map((d) => [d.clinic_id, d]));
}

/** Features and limits of the deal in force while the subscription is live. No prices. */
export async function liveDealFeatures(
  tx: Tx,
  clinicId: string,
): Promise<Map<string, Record<string, number | null>>> {
  const rows = await tx.execute<{ dock_id: string; limits: Record<string, number | null> }>(
    sql`SELECT dock_id, limits FROM app.clinic_deal_features(${clinicId}::uuid)`,
  );
  return new Map(rows.map((r) => [r.dock_id, r.limits]));
}
