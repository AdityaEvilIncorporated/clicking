// Drizzle schema for the Station + entitlement tables (T-005, docs/MASTER-PLAN.md §7).
// The SQL in ../migrations is the source of truth for DDL, RLS and grants; this file types the
// queries. `db/schema-drift.db.test.ts` fails if the two disagree on any table or column.
// Allowed values come straight from @clinic-os/schemas so the TS types can't drift either.
import {
  ConsentPurposeSchema,
  DockTierSchema,
  EncounterStatusSchema,
  EventTypeSchema,
  LanguageSchema,
  PrescriptionStatusSchema,
  RoleSchema,
  SexSchema,
} from '@clinic-os/schemas';
import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

/** Zod 4 exposes enum options as a plain array; Drizzle wants a non-empty tuple. */
const values = <T extends string>(options: readonly T[]) => options as readonly [T, ...T[]];

const id = () => uuid('id').primaryKey().defaultRandom();
const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'string' });
const createdAt = () => tz('created_at').notNull().defaultNow();
const updatedAt = () => tz('updated_at').notNull().defaultNow();
const clinicId = () =>
  uuid('clinic_id')
    .notNull()
    .references(() => clinics.id);

export const DATA_REGIONS = ['ap-mumbai-1', 'ap-hyderabad-1'] as const;
export const DRUG_SCHEDULES = ['H', 'H1', 'X'] as const;
export const DRUG_SOURCES = ['cdci', 'snomed_ct_india', 'brand_csv', 'custom'] as const;
export const SALT_SOURCES = ['cdci', 'snomed_ct_india', 'sample'] as const;
export const ALLERGY_GROUP_SOURCES = ['curated', 'sample'] as const;
export const SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due', 'cancelled'] as const;
export const OVERRIDE_SOURCES = ['override', 'trial'] as const;
export const DOCK_REQUEST_STATUSES = ['open', 'approved', 'declined'] as const;

// ───────────── Better Auth ─────────────

export const users = pgTable('users', {
  id: id(),
  email: text('email').notNull().unique(),
  email_verified: boolean('email_verified').notNull().default(false),
  full_name: text('full_name').notNull(),
  image: text('image'),
  is_super_admin: boolean('is_super_admin').notNull().default(false),
  created_at: createdAt(),
  updated_at: updatedAt(),
});

export const sessions = pgTable('sessions', {
  id: id(),
  user_id: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  token: text('token').notNull().unique(),
  expires_at: tz('expires_at').notNull(),
  ip_address: text('ip_address'),
  user_agent: text('user_agent'),
  created_at: createdAt(),
  updated_at: updatedAt(),
});

export const accounts = pgTable('accounts', {
  id: id(),
  user_id: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  account_id: text('account_id').notNull(),
  provider_id: text('provider_id').notNull(),
  access_token: text('access_token'),
  refresh_token: text('refresh_token'),
  id_token: text('id_token'),
  access_token_expires_at: tz('access_token_expires_at'),
  refresh_token_expires_at: tz('refresh_token_expires_at'),
  scope: text('scope'),
  password: text('password'),
  created_at: createdAt(),
  updated_at: updatedAt(),
});

export const verifications = pgTable('verifications', {
  id: id(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expires_at: tz('expires_at').notNull(),
  created_at: createdAt(),
  updated_at: updatedAt(),
});

// ───────────── Clinics and people ─────────────

export const clinics = pgTable('clinics', {
  id: id(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  city: text('city'),
  state: text('state'),
  timezone: text('timezone', { enum: ['Asia/Kolkata'] })
    .notNull()
    .default('Asia/Kolkata'),
  data_region: text('data_region', { enum: DATA_REGIONS }).notNull(),
  created_at: createdAt(),
});

export const clinicMemberships = pgTable('clinic_memberships', {
  id: id(),
  clinic_id: clinicId(),
  user_id: uuid('user_id')
    .notNull()
    .references(() => users.id),
  role: text('role', { enum: values(RoleSchema.options) }).notNull(),
  doctor_profile: jsonb('doctor_profile'),
  active: boolean('active').notNull().default(true),
  created_at: createdAt(),
});

export const patients = pgTable('patients', {
  id: id(),
  clinic_id: clinicId(),
  phone: text('phone').notNull(),
  full_name: text('full_name').notNull(),
  age_years: integer('age_years'),
  sex: text('sex', { enum: values(SexSchema.options) }),
  weight_kg: numeric('weight_kg', { precision: 5, scale: 2, mode: 'number' }),
  abha_number: text('abha_number'),
  allergies: jsonb('allergies').notNull().default([]),
  created_at: createdAt(),
});

export const consents = pgTable('consents', {
  id: id(),
  clinic_id: clinicId(),
  patient_id: uuid('patient_id').notNull(),
  purpose: text('purpose', { enum: values(ConsentPurposeSchema.options) }).notNull(),
  granted: boolean('granted').notNull(),
  notice_version: text('notice_version').notNull(),
  language: text('language', { enum: values(LanguageSchema.options) }).notNull(),
  recorded_by: uuid('recorded_by')
    .notNull()
    .references(() => users.id),
  recorded_at: tz('recorded_at').notNull().defaultNow(),
});

export const encounters = pgTable('encounters', {
  id: id(),
  clinic_id: clinicId(),
  patient_id: uuid('patient_id').notNull(),
  doctor_id: uuid('doctor_id').references(() => users.id),
  token_number: integer('token_number').notNull(),
  status: text('status', { enum: values(EncounterStatusSchema.options) }).notNull(),
  queue_position: integer('queue_position'),
  vitals: jsonb('vitals').notNull().default({}),
  created_at: createdAt(),
});

export const prescriptions = pgTable('prescriptions', {
  id: id(),
  clinic_id: clinicId(),
  encounter_id: uuid('encounter_id').notNull(),
  version: integer('version').notNull(),
  status: text('status', { enum: values(PrescriptionStatusSchema.options) }).notNull(),
  structured_rx: jsonb('structured_rx').notNull(),
  ai_draft_rx: jsonb('ai_draft_rx'),
  edit_diff: jsonb('edit_diff'),
  approved_at: tz('approved_at'),
  approved_by: uuid('approved_by').references(() => users.id),
  created_at: createdAt(),
});

// ───────────── Drug master ─────────────

/** One active ingredient of a brand, as stored in `drugs_master.ingredients` (0005). */
export interface DrugIngredient {
  salt: string;
  strength_mg: number | null;
}

export const salts = pgTable('salts', {
  id: id(),
  name: text('name').notNull().unique(),
  cdci_code: text('cdci_code').unique(),
  drug_classes: text('drug_classes').array().notNull().default(sql`'{}'`),
  max_daily_mg: numeric('max_daily_mg', { mode: 'number' }),
  source: text('source', { enum: SALT_SOURCES }).notNull(),
  created_at: createdAt(),
  updated_at: updatedAt(),
});

export const allergyGroups = pgTable('allergy_groups', {
  allergen: text('allergen').primaryKey(),
  covers: text('covers').array().notNull(),
  source: text('source', { enum: ALLERGY_GROUP_SOURCES }).notNull(),
  created_at: createdAt(),
  updated_at: updatedAt(),
});

export const drugsMaster = pgTable('drugs_master', {
  id: id(),
  clinic_id: uuid('clinic_id').references(() => clinics.id),
  brand_name: text('brand_name').notNull(),
  /** Display string, e.g. `amoxicillin + clavulanic acid`. The checks use `ingredients`. */
  generic_salt: text('generic_salt').notNull(),
  strength: text('strength'),
  dosage_form: text('dosage_form'),
  manufacturer: text('manufacturer'),
  /** NULL = not scheduled (OTC). */
  schedule: text('schedule', { enum: DRUG_SCHEDULES }),
  source: text('source', { enum: DRUG_SOURCES }).notNull(),
  ingredients: jsonb('ingredients').$type<DrugIngredient[]>().notNull().default([]),
  drug_classes: text('drug_classes').array().notNull().default(sql`'{}'`),
  brand_key: text('brand_key').generatedAlwaysAs(sql`app.drug_key(brand_name)`),
  brand_phonetic: text('brand_phonetic').generatedAlwaysAs(sql`app.drug_phonetic(brand_name)`),
  created_at: createdAt(),
  updated_at: updatedAt(),
});

export const aliasPhonetics = pgTable('alias_phonetics', {
  id: id(),
  drug_id: uuid('drug_id')
    .notNull()
    .references(() => drugsMaster.id, { onDelete: 'cascade' }),
  alias: text('alias').notNull(),
  /** Must equal `app.drug_phonetic(alias)` (CHECK). */
  dmetaphone: text('dmetaphone').notNull(),
  alias_key: text('alias_key').generatedAlwaysAs(sql`app.drug_key(alias)`),
  created_at: createdAt(),
});

export const doctorFormulary = pgTable('doctor_formulary', {
  id: id(),
  clinic_id: clinicId(),
  doctor_id: uuid('doctor_id')
    .notNull()
    .references(() => users.id),
  drug_id: uuid('drug_id')
    .notNull()
    .references(() => drugsMaster.id, { onDelete: 'cascade' }),
  use_count: integer('use_count').notNull().default(0),
  last_used_at: tz('last_used_at'),
  created_at: createdAt(),
});

// ───────────── Ports ─────────────

export const eventOutbox = pgTable('event_outbox', {
  id: id(),
  clinic_id: clinicId(),
  type: text('type', { enum: values(EventTypeSchema.options) }).notNull(),
  idempotency_key: text('idempotency_key').notNull(),
  payload: jsonb('payload').notNull(),
  version: integer('version').notNull().default(1),
  occurred_at: tz('occurred_at').notNull().defaultNow(),
  published_at: tz('published_at'),
  attempts: integer('attempts').notNull().default(0),
  last_error: text('last_error'),
  next_attempt_at: tz('next_attempt_at').notNull().defaultNow(),
});

export const auditLogs = pgTable('audit_logs', {
  id: id(),
  clinic_id: uuid('clinic_id').references(() => clinics.id),
  actor_user_id: uuid('actor_user_id').references(() => users.id),
  action: text('action').notNull(),
  entity_type: text('entity_type').notNull(),
  entity_id: uuid('entity_id'),
  metadata: jsonb('metadata').notNull().default({}),
  occurred_at: tz('occurred_at').notNull().defaultNow(),
});

// ───────────── Docks and entitlements ─────────────

export const docks = pgTable('docks', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  tier: text('tier', { enum: values(DockTierSchema.options) }).notNull(),
  description: text('description').notNull(),
  created_at: createdAt(),
});

export const dockVersions = pgTable('dock_versions', {
  id: id(),
  dock_id: text('dock_id')
    .notNull()
    .references(() => docks.id),
  version: text('version').notNull(),
  manifest: jsonb('manifest').notNull(),
  released_at: tz('released_at').notNull().defaultNow(),
});

export const plans = pgTable('plans', {
  id: id(),
  key: text('key').notNull().unique(),
  name: text('name').notNull(),
  monthly_price_paise: integer('monthly_price_paise').notNull(),
  active: boolean('active').notNull().default(true),
  created_at: createdAt(),
});

export const planDocks = pgTable(
  'plan_docks',
  {
    plan_id: uuid('plan_id')
      .notNull()
      .references(() => plans.id, { onDelete: 'cascade' }),
    dock_id: text('dock_id')
      .notNull()
      .references(() => docks.id),
    meter_limits: jsonb('meter_limits')
      .$type<Record<string, number | null>>()
      .notNull()
      .default({}),
  },
  (t) => [primaryKey({ columns: [t.plan_id, t.dock_id] })],
);

export const clinicSubscriptions = pgTable('clinic_subscriptions', {
  id: id(),
  clinic_id: clinicId(),
  plan_id: uuid('plan_id')
    .notNull()
    .references(() => plans.id),
  status: text('status', { enum: SUBSCRIPTION_STATUSES }).notNull(),
  starts_at: tz('starts_at').notNull().defaultNow(),
  ends_at: tz('ends_at'),
  created_at: createdAt(),
});

export const clinicDockOverrides = pgTable(
  'clinic_dock_overrides',
  {
    clinic_id: clinicId(),
    dock_id: text('dock_id')
      .notNull()
      .references(() => docks.id),
    enabled: boolean('enabled').notNull(),
    source: text('source', { enum: OVERRIDE_SOURCES }).notNull(),
    expires_at: tz('expires_at'),
    reason: text('reason'),
    created_by: uuid('created_by').references(() => users.id),
    created_at: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.clinic_id, t.dock_id] })],
);

export const dockRequests = pgTable('dock_requests', {
  id: id(),
  clinic_id: clinicId(),
  dock_id: text('dock_id')
    .notNull()
    .references(() => docks.id),
  requested_by: uuid('requested_by')
    .notNull()
    .references(() => users.id),
  note: text('note'),
  status: text('status', { enum: DOCK_REQUEST_STATUSES }).notNull().default('open'),
  created_at: createdAt(),
  resolved_at: tz('resolved_at'),
});

export const usageMeters = pgTable(
  'usage_meters',
  {
    clinic_id: clinicId(),
    dock_id: text('dock_id')
      .notNull()
      .references(() => docks.id),
    meter_key: text('meter_key').notNull(),
    period_start: date('period_start', { mode: 'string' }).notNull(),
    used: integer('used').notNull().default(0),
    updated_at: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.clinic_id, t.dock_id, t.meter_key, t.period_start] })],
);

export const featureFlags = pgTable('feature_flags', {
  id: id(),
  key: text('key').notNull(),
  clinic_id: uuid('clinic_id').references(() => clinics.id),
  enabled: boolean('enabled').notNull().default(false),
  description: text('description'),
  created_at: createdAt(),
});

/** Every table in this file, keyed by its SQL name (used by the drift and isolation tests). */
export const tables = {
  users,
  sessions,
  accounts,
  verifications,
  clinics,
  clinic_memberships: clinicMemberships,
  patients,
  consents,
  encounters,
  prescriptions,
  salts,
  allergy_groups: allergyGroups,
  drugs_master: drugsMaster,
  alias_phonetics: aliasPhonetics,
  doctor_formulary: doctorFormulary,
  event_outbox: eventOutbox,
  audit_logs: auditLogs,
  docks,
  dock_versions: dockVersions,
  plans,
  plan_docks: planDocks,
  clinic_subscriptions: clinicSubscriptions,
  clinic_dock_overrides: clinicDockOverrides,
  dock_requests: dockRequests,
  usage_meters: usageMeters,
  feature_flags: featureFlags,
} as const;
