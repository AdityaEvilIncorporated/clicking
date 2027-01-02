// Drizzle schema of the CONTROL PLANE database (D-024, T-018): zero PHI. The SQL in
// ../../migrations/control is the source of truth; test/schema.db.test.ts fails on drift.
import { DockTierSchema, RoleSchema, SWITCHABLE_CHECKS } from '@clinic-os/schemas';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uuid,
  date,
} from 'drizzle-orm/pg-core';
import {
  createdAt,
  DATA_REGIONS,
  DOCK_REQUEST_STATUSES,
  id,
  OVERRIDE_SOURCES,
  SUBSCRIPTION_STATUSES,
  tz,
  updatedAt,
  values,
} from './shared';

const clinicId = () =>
  uuid('clinic_id')
    .notNull()
    .references(() => clinics.id);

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
  /** Better Auth twoFactor plugin (control 0006, T-009). Mandatory for super admins. */
  two_factor_enabled: boolean('two_factor_enabled').notNull().default(false),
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
  totp_verified_at: tz('totp_verified_at'),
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

/**
 * The `users` table as Better Auth sees it (T-009): every column except is_super_admin.
 * Drizzle names every column in an INSERT (as DEFAULT if unset) and Postgres needs INSERT
 * privilege on each, so Better Auth (clinic_auth, no grant on is_super_admin) must not know the
 * column at all. Same table, narrower view; use `users` everywhere else.
 */
export const authUsers = pgTable('users', {
  id: id(),
  email: text('email').notNull().unique(),
  email_verified: boolean('email_verified').notNull().default(false),
  full_name: text('full_name').notNull(),
  image: text('image'),
  created_at: createdAt(),
  updated_at: updatedAt(),
  two_factor_enabled: boolean('two_factor_enabled').notNull().default(false),
});

/** Better Auth twoFactor plugin: TOTP secret + backup codes, encrypted by Better Auth. */
export const twoFactors = pgTable('two_factors', {
  id: id(),
  user_id: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  secret: text('secret').notNull(),
  backup_codes: text('backup_codes').notNull(),
  verified: boolean('verified').notNull().default(true),
  failed_verification_count: integer('failed_verification_count').notNull().default(0),
  locked_until: tz('locked_until'),
});

// ───────────── Clinics and memberships ─────────────

export const clinics = pgTable('clinics', {
  id: id(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  city: text('city'),
  state: text('state'),
  address: text('address'),
  timezone: text('timezone', { enum: ['Asia/Kolkata'] })
    .notNull()
    .default('Asia/Kolkata'),
  data_region: text('data_region', { enum: DATA_REGIONS }).notNull(),
  created_at: createdAt(),
  /** AES-256-GCM ciphertext of a BYO patient DB's clinic_app URL (src/crypto.ts). NULL = shared DB. */
  patient_db_url_enc: text('patient_db_url_enc'),
  patient_db_region_note: text('patient_db_region_note'),
  patient_db_verified_at: tz('patient_db_verified_at'),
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
  /** The plan at sign-up. Copied into the clinic's first deal and not read after that (T-094). */
  plan_id: uuid('plan_id').references(() => plans.id),
  status: text('status', { enum: SUBSCRIPTION_STATUSES }).notNull(),
  starts_at: tz('starts_at').notNull().defaultNow(),
  ends_at: tz('ends_at'),
  notice_sent_at: tz('notice_sent_at'),
  notice_note: text('notice_note'),
  created_at: createdAt(),
});

// ───────────── Each clinic's own deal (control 0016, T-094): one row per version, never changed ─────────────

export const DEAL_BILLING_PERIODS = ['monthly', 'quarterly', 'yearly'] as const;
/** 'none' until AnAtom has a GSTIN: then no clinic is told anything about GST. */
export const DEAL_GST = ['none', 'included', 'extra'] as const;

export interface DealFeature {
  /** Per billing period, on top of the amount. null = part of the amount. */
  addon_price_paise: number | null;
  /** Monthly limit per meter. null = unlimited. */
  limits: Record<string, number | null>;
}

export const clinicDeals = pgTable('clinic_deals', {
  id: id(),
  clinic_id: clinicId(),
  version: integer('version').notNull(),
  effective_from: tz('effective_from').notNull().defaultNow(),
  template_plan_id: uuid('template_plan_id').references(() => plans.id),
  name: text('name').notNull(),
  billing_period: text('billing_period', { enum: DEAL_BILLING_PERIODS }).notNull(),
  amount_paise: integer('amount_paise').notNull(),
  gst: text('gst', { enum: DEAL_GST }).notNull(),
  setup_fee_paise: integer('setup_fee_paise').notNull().default(0),
  discount_paise: integer('discount_paise').notNull().default(0),
  discount_ends_on: date('discount_ends_on', { mode: 'string' }),
  /** Keyed by dock id. */
  features: jsonb('features').$type<Record<string, DealFeature>>().notNull(),
  trial_ends_on: date('trial_ends_on', { mode: 'string' }),
  starts_on: date('starts_on', { mode: 'string' }).notNull(),
  renews_on: date('renews_on', { mode: 'string' }),
  created_by: uuid('created_by').references(() => users.id),
  created_at: createdAt(),
});

/** Only a Super Admin can read or add these (row security). */
export const clinicDealNotes = pgTable('clinic_deal_notes', {
  deal_id: uuid('deal_id')
    .primaryKey()
    .references(() => clinicDeals.id),
  notes: text('notes').notNull(),
});

// What each clinic has paid (control 0017, T-073). Rows never change; a wrong one is reversed.
/** What a person can enter. Autopay and online payments are written by the database only (0018, 0040). */
export const PAYMENT_METHODS = ['upi', 'bank_transfer', 'cash', 'card'] as const;

export const clinicPayments = pgTable('clinic_payments', {
  id: id(),
  clinic_id: clinicId(),
  amount_paise: integer('amount_paise').notNull(),
  paid_on: date('paid_on', { mode: 'string' }).notNull(),
  method: text('method', { enum: [...PAYMENT_METHODS, 'autopay', 'online'] }).notNull(),
  reference: text('reference'),
  note: text('note'),
  reverses_id: uuid('reverses_id'),
  created_by: uuid('created_by').references(() => users.id),
  created_at: createdAt(),
});

/** The bill for each payment (control 0043, T-183). Only the database's own functions touch these. */
export const clinicBills = pgTable('clinic_bills', {
  id: id(),
  clinic_id: clinicId(),
  payment_id: uuid('payment_id')
    .notNull()
    .unique()
    .references(() => clinicPayments.id),
  number: text('number').notNull().unique(),
  issued_on: date('issued_on').notNull(),
  clinic_name: text('clinic_name').notNull(),
  clinic_address: text('clinic_address'),
  seller: jsonb('seller'),
  mail: text('mail', { enum: ['bill', 'cancelled'] }),
  mail_tries: integer('mail_tries').notNull().default(0),
  mail_tried_at: tz('mail_tried_at'),
  mailed_at: tz('mailed_at'),
  created_at: createdAt(),
});

/** The last bill number of each financial year. */
export const clinicBillNumbers = pgTable('clinic_bill_numbers', {
  year: text('year').primaryKey(),
  last: integer('last').notNull(),
});

/** A payment that a clinic made itself (control 0040, T-180). Written by the database only. */
export const clinicOnlinePayments = pgTable('clinic_online_payments', {
  id: id(),
  clinic_id: clinicId(),
  provider: text('provider').notNull(),
  live: boolean('live').notNull(),
  amount_paise: integer('amount_paise').notNull(),
  status: text('status', { enum: ['open', 'paid', 'closed'] })
    .notNull()
    .default('open'),
  payment_id: uuid('payment_id').references(() => clinicPayments.id),
  created_by: uuid('created_by').references(() => users.id),
  created_at: createdAt(),
  updated_at: tz('updated_at').notNull().defaultNow(),
});

// A clinic's owner agrees to the price and terms online (control 0042, T-182).
export const agreementProvider = pgTable('agreement_provider', {
  id: integer('id').primaryKey().default(1),
  owner_name: text('owner_name').notNull(),
  address: text('address').notNull(),
  contact_number: text('contact_number').notNull(),
  email: text('email').notNull(),
  courts: text('courts').notNull(),
  support_hours: text('support_hours').notNull(),
  gstin: text('gstin'),
  updated_by: uuid('updated_by')
    .notNull()
    .references(() => users.id),
  updated_at: tz('updated_at').notNull().defaultNow(),
});

/** Clinics closed until their owner has agreed (control 0044). Only the database's functions use it. */
export const clinicsToOpen = pgTable('clinics_to_open', {
  clinic_id: uuid('clinic_id')
    .primaryKey()
    .references(() => clinics.id),
  added_by: uuid('added_by')
    .notNull()
    .references(() => users.id),
  added_at: tz('added_at').notNull().defaultNow(),
  opened_at: tz('opened_at'),
});

/** New clinics, closed from agreeing until the first payment (control 0048). As clinics_to_open. */
export const clinicsToPay = pgTable('clinics_to_pay', {
  clinic_id: uuid('clinic_id')
    .primaryKey()
    .references(() => clinics.id),
  agreed_at: tz('agreed_at'),
  opened_at: tz('opened_at'),
});

/** Written by the database's own functions only, like the agreements below. */
export const clinicAgreementRequests = pgTable('clinic_agreement_requests', {
  id: id(),
  clinic_id: clinicId(),
  price_fixed_months: integer('price_fixed_months').notNull(),
  medicine_details_signed: boolean('medicine_details_signed').notNull(),
  must_agree_first: boolean('must_agree_first').notNull(),
  asked_by: uuid('asked_by')
    .notNull()
    .references(() => users.id),
  asked_at: tz('asked_at').notNull().defaultNow(),
  closed_at: tz('closed_at'),
});

/** What was agreed, whole. A row never changes, except for its emailed copy. */
export const clinicAgreements = pgTable('clinic_agreements', {
  id: id(),
  clinic_id: clinicId(),
  request_id: uuid('request_id')
    .notNull()
    .references(() => clinicAgreementRequests.id),
  deal_id: uuid('deal_id')
    .notNull()
    .references(() => clinicDeals.id),
  text_version: text('text_version').notNull(),
  document: jsonb('document').$type<Record<string, unknown>>().notNull(),
  sha256: text('sha256').notNull(),
  user_id: uuid('user_id')
    .notNull()
    .references(() => users.id),
  email: text('email').notNull(),
  full_name: text('full_name').notNull(),
  clinic_address: text('clinic_address').notNull(),
  voice_outside_india: boolean('voice_outside_india'),
  ip_address: text('ip_address'),
  browser: text('browser'),
  agreed_at: tz('agreed_at').notNull().defaultNow(),
  copy_tried_at: tz('copy_tried_at'),
  copy_tries: integer('copy_tries').notNull().default(0),
  copy_emailed_at: tz('copy_emailed_at'),
});

export const AUTOPAY_PERIODS = ['monthly', 'quarterly', 'half_yearly', 'yearly'] as const;

/** One set of autopay terms of a clinic (control 0018, T-113). */
export const clinicAutopays = pgTable('clinic_autopays', {
  id: id(),
  clinic_id: clinicId(),
  provider: text('provider').notNull(),
  live: boolean('live').notNull(),
  amount_paise: integer('amount_paise').notNull(),
  max_paise: integer('max_paise').notNull(),
  billing_period: text('billing_period', { enum: AUTOPAY_PERIODS }).notNull(),
  first_charge_on: date('first_charge_on', { mode: 'string' }).notNull(),
  ends_on: date('ends_on', { mode: 'string' }),
  status: text('status', {
    enum: ['awaiting_approval', 'approving', 'active', 'paused', 'ended'],
  })
    .notNull()
    .default('awaiting_approval'),
  paused_by: text('paused_by', { enum: ['admin', 'clinic'] }),
  end_reason: text('end_reason', { enum: ['admin', 'clinic', 'replaced', 'finished'] }),
  mandate_ref: text('mandate_ref'),
  approved_by: uuid('approved_by').references(() => users.id),
  approved_at: tz('approved_at'),
  ended_at: tz('ended_at'),
  provider_closed_at: tz('provider_closed_at'),
  created_by: uuid('created_by').references(() => users.id),
  created_at: createdAt(),
  updated_at: tz('updated_at').notNull().defaultNow(),
});

/** One charge per clinic and period, ever. Written by the database's autopay functions only. */
export const clinicAutopayCharges = pgTable('clinic_autopay_charges', {
  id: id(),
  clinic_id: clinicId(),
  autopay_id: uuid('autopay_id')
    .notNull()
    .references(() => clinicAutopays.id),
  period_from: date('period_from', { mode: 'string' }).notNull(),
  period_to: date('period_to', { mode: 'string' }).notNull(),
  charge_on: date('charge_on', { mode: 'string' }).notNull(),
  amount_paise: integer('amount_paise').notNull(),
  status: text('status', {
    enum: ['planned', 'scheduled', 'paid', 'failed', 'cancelled', 'skipped'],
  }).notNull(),
  reason: text('reason'),
  payment_id: uuid('payment_id').references(() => clinicPayments.id),
  created_at: createdAt(),
  updated_at: tz('updated_at').notNull().defaultNow(),
});

/** What the daily check against the payment company found. */
export const clinicAutopayDifferences = pgTable('clinic_autopay_differences', {
  id: id(),
  clinic_id: clinicId(),
  autopay_id: uuid('autopay_id')
    .notNull()
    .references(() => clinicAutopays.id),
  charge_id: uuid('charge_id').references(() => clinicAutopayCharges.id),
  kind: text('kind', {
    enum: [
      'approval_missing',
      'paid_only_there',
      'paid_only_here',
      'amount_differs',
      'unknown_charge',
    ],
  }).notNull(),
  ours_paise: integer('ours_paise'),
  theirs_paise: integer('theirs_paise'),
  found_at: tz('found_at').notNull().defaultNow(),
});

/** A Super Admin's yes to real money, for one saved version of the payment connection. */
export const autopayLive = pgTable('autopay_live', {
  id: integer('id').primaryKey().default(1),
  config_version: integer('config_version'),
  last_check_on: date('last_check_on', { mode: 'string' }),
  // Set-up done at the payment company, for its test or its real account (control 0028, T-132).
  webhook_set_for: text('webhook_set_for', { enum: ['test', 'live'] }),
  upi_on_for: text('upi_on_for', { enum: ['test', 'live'] }),
  upi_high_on_for: text('upi_high_on_for', { enum: ['test', 'live'] }),
  tried_at: tz('tried_at'),
  keys_state: text('keys_state', { enum: ['ok', 'refused', 'unreachable'] }),
  keys_version: integer('keys_version'),
  keys_checked_at: tz('keys_checked_at'),
  updated_by: uuid('updated_by').references(() => users.id),
  updated_at: tz('updated_at').notNull().defaultNow(),
});

/** Whether Soma sends WhatsApp messages for a clinic, and how many a month (control 0023, T-053). */
export const clinicWhatsapp = pgTable('clinic_whatsapp', {
  clinic_id: uuid('clinic_id')
    .primaryKey()
    .references(() => clinics.id),
  enabled: boolean('enabled').notNull().default(false),
  monthly_limit: integer('monthly_limit').notNull().default(1000),
  updated_by: uuid('updated_by').references(() => users.id),
  updated_at: tz('updated_at').notNull().defaultNow(),
});

/** The set-up at Meta, and a Super Admin's yes to real messages (control 0033, T-133). */
export const whatsappLive = pgTable('whatsapp_live', {
  id: integer('id').primaryKey().default(1),
  config_version: integer('config_version'),
  business_verified_at: tz('business_verified_at'),
  india_storage_for: text('india_storage_for'),
  webhook_set_for: text('webhook_set_for'),
  texts_approved_for: text('texts_approved_for'),
  arrived_for: text('arrived_for'),
  webhook_seen_for: text('webhook_seen_for'),
  test_id: uuid('test_id'),
  test_for: text('test_for'),
  test_status: text('test_status', { enum: ['waiting', 'sent', 'delivered', 'read', 'failed'] }),
  test_reason: text('test_reason'),
  test_at: tz('test_at'),
  updated_by: uuid('updated_by').references(() => users.id),
  updated_at: tz('updated_at').notNull().defaultNow(),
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

// ───────────── Patient DB routing + mirror sync queue (control 0004) ─────────────

export const clinicSyncState = pgTable('clinic_sync_state', {
  clinic_id: uuid('clinic_id')
    .primaryKey()
    .references(() => clinics.id),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  synced_version: bigint('synced_version', { mode: 'number' }).notNull().default(0),
  changed_at: tz('changed_at').notNull().defaultNow(),
  synced_at: tz('synced_at'),
  attempts: integer('attempts').notNull().default(0),
  next_attempt_at: tz('next_attempt_at').notNull().defaultNow(),
  last_error: text('last_error'),
});

// ───────────── Per-clinic scribe gate (control 0007, T-021): counts only, no PHI ─────────────

export const SCRIBE_EVAL_DATASETS = ['owner_clips', 'synthetic_gold'] as const;
export const SCRIBE_AI_MODES = ['mock', 'dev_synthetic', 'vertex_mumbai', 'vertex_global'] as const;

export const scribeEvalRuns = pgTable('scribe_eval_runs', {
  id: id(),
  clinic_id: clinicId(),
  dataset: text('dataset', { enum: values(SCRIBE_EVAL_DATASETS) }).notNull(),
  provider: text('provider').notNull(),
  ai_mode: text('ai_mode', { enum: values(SCRIBE_AI_MODES) }).notNull(),
  cases: integer('cases').notNull(),
  tp: integer('tp').notNull(),
  fp: integer('fp').notNull(),
  fn: integer('fn').notNull(),
  predicted_rows: integer('predicted_rows').notNull(),
  hallucinated_rows: integer('hallucinated_rows').notNull(),
  pipeline_version: text('pipeline_version').notNull(),
  report_sha256: text('report_sha256'),
  /** Set for `vertex_global` runs (control 0031). */
  model_id: text('model_id'),
  reading: text('reading', { enum: ['one_step', 'text_first'] }),
  recorded_by: uuid('recorded_by').references(() => users.id),
  recorded_at: tz('recorded_at').notNull().defaultNow(),
});

export const clinicScribeSettings = pgTable('clinic_scribe_settings', {
  clinic_id: uuid('clinic_id')
    .primaryKey()
    .references(() => clinics.id),
  live: boolean('live').notNull().default(false),
  eval_run_id: uuid('eval_run_id').references(() => scribeEvalRuns.id),
  changed_by: uuid('changed_by').references(() => users.id),
  changed_at: tz('changed_at').notNull().defaultNow(),
});

// ───────────── Paid Google for one or two consenting clinics (control 0031, T-095) ─────────────

export const clinicGoogleScribe = pgTable('clinic_google_scribe', {
  clinic_id: uuid('clinic_id')
    .primaryKey()
    .references(() => clinics.id),
  enabled: boolean('enabled').notNull().default(false),
  model_id: text('model_id'),
  monthly_limit_inr: integer('monthly_limit_inr'),
  agreement_in_use: boolean('agreement_in_use').notNull().default(false),
  consent_in_use: boolean('consent_in_use').notNull().default(false),
  memory_copy_off: boolean('memory_copy_off').notNull().default(false),
  updated_by: uuid('updated_by').references(() => users.id),
  updated_at: tz('updated_at').notNull().defaultNow(),
});

/** Every change to a clinic's prescription checks (control 0049, D-067). The newest row counts. */
export const clinicCheckChanges = pgTable('clinic_check_changes', {
  id: id(),
  clinic_id: clinicId(),
  check_id: text('check_id', { enum: SWITCHABLE_CHECKS }).notNull(),
  off: boolean('off').notNull(),
  reason: text('reason'),
  changed_by: uuid('changed_by')
    .notNull()
    .references(() => users.id),
  changed_at: tz('changed_at')
    .notNull()
    .default(sql`clock_timestamp()`),
});

/** One row per call to Google: how long, which model, how much. Never what or who. */
export const googleScribeCalls = pgTable('google_scribe_calls', {
  id: id(),
  clinic_id: clinicId(),
  model_id: text('model_id').notNull(),
  seconds: integer('seconds').notNull(),
  cost_paise: integer('cost_paise').notNull(),
  started_at: tz('started_at').notNull().defaultNow(),
  settled_at: tz('settled_at'),
});

// ───────────── Clinic staff invites (control 0008, T-026) ─────────────

export const INVITE_STATUSES = ['pending', 'accepted', 'revoked'] as const;

export const clinicInvites = pgTable('clinic_invites', {
  id: id(),
  clinic_id: clinicId(),
  email: text('email').notNull(),
  full_name: text('full_name').notNull(),
  role: text('role', { enum: values(RoleSchema.options) }).notNull(),
  doctor_profile: jsonb('doctor_profile'),
  invited_by: uuid('invited_by')
    .notNull()
    .references(() => users.id),
  status: text('status', { enum: INVITE_STATUSES }).notNull().default('pending'),
  created_at: createdAt(),
  accepted_at: tz('accepted_at'),
  /** When the email provider last accepted the invitation email. null = never (control 0025). */
  emailed_at: tz('emailed_at'),
});

/** Counts invitation emails. Only app.start_invite_email() reads or writes it (control 0025). */
export const clinicInviteEmails = pgTable('clinic_invite_emails', {
  id: id(),
  clinic_id: clinicId(),
  email: text('email').notNull(),
  started_at: tz('started_at').notNull().defaultNow(),
});

// ───────────── No-code provider configs & data mode (control 0010, T-028, D-031) ─────────────

export const PROVIDER_KINDS = [
  'ai',
  'storage',
  'realtime',
  'whatsapp',
  'email',
  'payments',
] as const;
export const SYSTEM_DATA_MODES = ['synthetic', 'real'] as const;

export const providerConfigs = pgTable('provider_configs', {
  kind: text('kind', { enum: PROVIDER_KINDS }).primaryKey(),
  provider_id: text('provider_id').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
  secret_enc: text('secret_enc'),
  secret_hints: jsonb('secret_hints').$type<Record<string, string>>().notNull().default({}),
  version: integer('version').notNull().default(1),
  updated_by: uuid('updated_by').references(() => users.id),
  updated_at: updatedAt(),
});

export const systemSettings = pgTable('system_settings', {
  id: integer('id').primaryKey().default(1),
  data_mode: text('data_mode', { enum: SYSTEM_DATA_MODES }).notNull().default('synthetic'),
  /** Set only by the migration login (control 0024): this database holds test data for good. */
  test_system: boolean('test_system').notNull().default(false),
  real_mode_confirmed_at: tz('real_mode_confirmed_at'),
  real_mode_confirmed_by: uuid('real_mode_confirmed_by').references(() => users.id),
  version: integer('version').notNull().default(1),
  updated_by: uuid('updated_by').references(() => users.id),
  updated_at: updatedAt(),
});

export const platformAuditEvents = pgTable('platform_audit_events', {
  id: id(),
  actor_user_id: uuid('actor_user_id').references(() => users.id),
  action: text('action').notNull(),
  target: text('target').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  created_at: createdAt(),
});

// ───────────── Admin access levels (control 0014, T-070) ─────────────
// A Super Admin is users.is_super_admin; admin_staff holds the other levels.

export const ADMIN_STAFF_LEVELS = ['editor', 'support'] as const;
export const ADMIN_INVITE_LEVELS = ['super_admin', ...ADMIN_STAFF_LEVELS] as const;

export const adminStaff = pgTable('admin_staff', {
  user_id: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  level: text('level', { enum: ADMIN_STAFF_LEVELS }).notNull(),
  created_at: createdAt(),
  updated_at: updatedAt(),
});

/** One row: the Super Admin whom nobody can lower or remove (control 0047, T-187). */
export const firstSuperAdmin = pgTable('first_super_admin', {
  only_one: boolean('only_one').primaryKey().default(true),
  user_id: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
});

export const adminInvites = pgTable('admin_invites', {
  id: id(),
  email: text('email').notNull(),
  level: text('level', { enum: ADMIN_INVITE_LEVELS }).notNull(),
  invited_by: uuid('invited_by')
    .notNull()
    .references(() => users.id),
  status: text('status', { enum: INVITE_STATUSES }).notNull().default('pending'),
  created_at: createdAt(),
  expires_at: tz('expires_at').notNull(),
  accepted_at: tz('accepted_at'),
});

// ───────────── Content store (control 0015, T-071) ─────────────
// What each key may hold is set in packages/station/src/content.

export const contentDrafts = pgTable(
  'content_drafts',
  {
    key: text('key').notNull(),
    lang: text('lang', { enum: ['en', 'hi'] }).notNull(),
    value: jsonb('value').$type<object>().notNull(),
    revision: uuid('revision').notNull().defaultRandom(),
    updated_by: uuid('updated_by').references(() => users.id),
    updated_at: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.key, t.lang] })],
);

export const contentVersions = pgTable('content_versions', {
  id: id(),
  key: text('key').notNull(),
  lang: text('lang', { enum: ['en', 'hi'] }).notNull(),
  version: integer('version').notNull(),
  value: jsonb('value').$type<object>().notNull(),
  restored_from: integer('restored_from'),
  published_by: uuid('published_by')
    .notNull()
    .references(() => users.id),
  published_at: tz('published_at').notNull().defaultNow(),
});

// ───────────── Support & enquiries inbox (control 0037, T-161) ─────────────

export const SUPPORT_ROLES = ['owner', 'doctor', 'receptionist', 'nurse', 'lab'] as const;
export const SUPPORT_KINDS = ['contact', 'problem'] as const;
export const SUPPORT_STATUSES = ['open', 'in_progress', 'resolved', 'closed'] as const;
export const SUPPORT_URGENCIES = ['normal', 'urgent'] as const;
export const SUPPORT_CATEGORIES = [
  'demo',
  'pricing',
  'general',
  'bug',
  'billing_print',
  'scribe',
  'appointments',
  'lab',
  'reception',
  'other',
] as const;

export const supportSubmissions = pgTable('support_submissions', {
  id: id(),
  kind: text('kind', { enum: SUPPORT_KINDS }).notNull(),
  status: text('status', { enum: SUPPORT_STATUSES }).notNull().default('open'),
  urgency: text('urgency', { enum: SUPPORT_URGENCIES }).notNull().default('normal'),
  error_ref: text('error_ref'),
  clinic_id: uuid('clinic_id').references(() => clinics.id, { onDelete: 'set null' }),
  user_id: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  reporter_role: text('reporter_role', { enum: SUPPORT_ROLES }),
  reporter_name: text('reporter_name').notNull(),
  reporter_email: text('reporter_email'),
  contact_number: text('contact_number'),
  clinic_name: text('clinic_name'),
  category: text('category', { enum: SUPPORT_CATEGORIES }).notNull().default('general'),
  page_path: text('page_path'),
  subject: text('subject').notNull(),
  message: text('message').notNull(),
  admin_note: text('admin_note'),
  resolved_by: uuid('resolved_by').references(() => users.id, { onDelete: 'set null' }),
  resolved_at: tz('resolved_at'),
  created_at: createdAt(),
  updated_at: updatedAt(),
});

/** Every control-plane table, keyed by its SQL name (drift and placement tests). */
export const controlTables = {
  users,
  sessions,
  accounts,
  verifications,
  two_factors: twoFactors,
  clinics,
  clinic_memberships: clinicMemberships,
  docks,
  dock_versions: dockVersions,
  plans,
  plan_docks: planDocks,
  clinic_subscriptions: clinicSubscriptions,
  clinic_deals: clinicDeals,
  clinic_deal_notes: clinicDealNotes,
  clinic_payments: clinicPayments,
  clinic_online_payments: clinicOnlinePayments,
  clinic_bills: clinicBills,
  clinic_bill_numbers: clinicBillNumbers,
  agreement_provider: agreementProvider,
  clinics_to_open: clinicsToOpen,
  clinics_to_pay: clinicsToPay,
  clinic_agreement_requests: clinicAgreementRequests,
  clinic_agreements: clinicAgreements,
  clinic_autopays: clinicAutopays,
  clinic_autopay_charges: clinicAutopayCharges,
  clinic_autopay_differences: clinicAutopayDifferences,
  autopay_live: autopayLive,
  whatsapp_live: whatsappLive,
  clinic_whatsapp: clinicWhatsapp,
  clinic_dock_overrides: clinicDockOverrides,
  dock_requests: dockRequests,
  usage_meters: usageMeters,
  feature_flags: featureFlags,
  clinic_sync_state: clinicSyncState,
  scribe_eval_runs: scribeEvalRuns,
  clinic_scribe_settings: clinicScribeSettings,
  clinic_google_scribe: clinicGoogleScribe,
  clinic_check_changes: clinicCheckChanges,
  google_scribe_calls: googleScribeCalls,
  clinic_invites: clinicInvites,
  clinic_invite_emails: clinicInviteEmails,
  provider_configs: providerConfigs,
  system_settings: systemSettings,
  platform_audit_events: platformAuditEvents,
  admin_staff: adminStaff,
  admin_invites: adminInvites,
  first_super_admin: firstSuperAdmin,
  content_drafts: contentDrafts,
  content_versions: contentVersions,
  support_submissions: supportSubmissions,
} as const;
