// Shared column helpers and value lists for the control-plane and patient-DB Drizzle schemas.
import { timestamp, uuid } from 'drizzle-orm/pg-core';

/** Zod 4 exposes enum options as a plain array; Drizzle wants a non-empty tuple. */
export const values = <T extends string>(options: readonly T[]) => options as readonly [T, ...T[]];

export const id = () => uuid('id').primaryKey().defaultRandom();
export const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'string' });
export const createdAt = () => tz('created_at').notNull().defaultNow();
export const updatedAt = () => tz('updated_at').notNull().defaultNow();

export const DATA_REGIONS = ['ap-mumbai-1', 'ap-hyderabad-1'] as const;
export const DRUG_SCHEDULES = ['H', 'H1', 'X'] as const;
/** A pharmacist also signs `OTC`; drugs_master stores it as NULL. */
export const SIGNED_SCHEDULES = ['OTC', ...DRUG_SCHEDULES] as const;
export const DRUG_LIST_KINDS = ['cdci', 'before'] as const;
export const DRUG_LIST_STATUSES = ['loading', 'ready', 'active', 'previous', 'retired'] as const;
export const DRUG_SOURCES = ['cdci', 'snomed_ct_india', 'brand_csv', 'custom'] as const;
export const SALT_SOURCES = ['cdci', 'snomed_ct_india', 'sample'] as const;
export const ALLERGY_GROUP_SOURCES = ['curated', 'sample'] as const;
export const SUBSCRIPTION_STATUSES = [
  'trialing',
  'active',
  'past_due',
  'paused',
  'cancelled',
] as const;
export const OVERRIDE_SOURCES = ['override', 'trial'] as const;
export const DOCK_REQUEST_STATUSES = ['open', 'approved', 'declined'] as const;
