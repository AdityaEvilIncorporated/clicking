// Drizzle schema of a PATIENT database (D-024, T-018): the shared Mumbai patient DB and every BYO
// one. The SQL in ../../migrations/patient is the source of truth; test/schema.db.test.ts fails on
// drift. User ids are plain uuids here (the users table is in the control plane).
import {
  ConsentPurposeSchema,
  EncounterStatusSchema,
  EventTypeSchema,
  LanguageSchema,
  PrescriptionStatusSchema,
  RoleSchema,
  SexSchema,
  type RxApprover,
  type RxSafetyOverride,
  type SwitchableCheck,
} from '@clinic-os/schemas';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  customType,
  date,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  ALLERGY_GROUP_SOURCES,
  createdAt,
  DRUG_LIST_KINDS,
  DRUG_LIST_STATUSES,
  DRUG_SCHEDULES,
  DRUG_SOURCES,
  id,
  SALT_SOURCES,
  SIGNED_SCHEDULES,
  tz,
  updatedAt,
  values,
} from './shared';

const clinicId = () =>
  uuid('clinic_id')
    .notNull()
    .references(() => clinicMirror.clinic_id);

// ───────────── Mirrors of control-plane decisions (patient 0002 / 0007) ─────────────

export const clinicMirror = pgTable('clinic_mirror', {
  clinic_id: uuid('clinic_id').primaryKey(),
  version: bigint('version', { mode: 'number' }).notNull(),
  snapshot_at: tz('snapshot_at').notNull(),
  refresh_after: tz('refresh_after'),
  synced_at: tz('synced_at').notNull().defaultNow(),
});

export const clinicDocksCache = pgTable(
  'clinic_docks_cache',
  {
    clinic_id: clinicId(),
    dock_id: text('dock_id').notNull(),
    expires_at: tz('expires_at'),
  },
  (t) => [primaryKey({ columns: [t.clinic_id, t.dock_id] })],
);

export const clinicMembersCache = pgTable(
  'clinic_members_cache',
  {
    clinic_id: clinicId(),
    user_id: uuid('user_id').notNull(),
    role: text('role', { enum: values(RoleSchema.options) }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.clinic_id, t.user_id] })],
);

// ───────────── Patients and the consultation record ─────────────

export const patients = pgTable('patients', {
  id: id(),
  clinic_id: clinicId(),
  /** Assigned atomically per clinic by BEFORE INSERT trigger patients_assign_code (patient 0038). */
  patient_number: integer('patient_number')
    .notNull()
    .default(sql`NULL`),
  patient_code: text('patient_code')
    .notNull()
    .default(sql`NULL`),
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
  recorded_by: uuid('recorded_by').notNull(),
  recorded_at: tz('recorded_at').notNull().defaultNow(),
});

export const encounters = pgTable('encounters', {
  id: id(),
  clinic_id: clinicId(),
  patient_id: uuid('patient_id').notNull(),
  doctor_id: uuid('doctor_id'),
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
  approved_by: uuid('approved_by'),
  /** The approving doctor's details at approval (0020); null on older approved rows. */
  approver: jsonb('approver').$type<RxApprover>(),
  /** Overridden safety warnings with the doctor's typed reasons (0020). */
  safety_overrides: jsonb('safety_overrides').$type<RxSafetyOverride[]>(),
  /** Medicines (places from 0) whose dose was copied and not confirmed yet (0032). */
  doses_to_confirm: integer('doses_to_confirm')
    .array()
    .notNull()
    .default(sql`'{}'`),
  /** The checks that were switched off for the clinic at the approval (0039, D-067). */
  checks_off: text('checks_off')
    .array()
    .$type<SwitchableCheck[]>()
    .notNull()
    .default(sql`'{}'`),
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
  drug_classes: text('drug_classes')
    .array()
    .notNull()
    .default(sql`'{}'`),
  max_daily_mg: numeric('max_daily_mg', { mode: 'number' }),
  source: text('source', { enum: SALT_SOURCES }).notNull(),
  /** The signature behind the facts above and below (T-057). Without one they stay empty. */
  review_id: uuid('review_id'),
  schedule: text('schedule', { enum: SIGNED_SCHEDULES }),
  allergy_reviewed: boolean('allergy_reviewed').notNull().default(false),
  dose_reviewed: boolean('dose_reviewed').notNull().default(false),
  /** The main substance this one is the same medicine as, signed (T-128). */
  same_as: text('same_as'),
  /** Signed: a mg of this substance counts as a mg of `same_as`. */
  same_strength: boolean('same_strength'),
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
  clinic_id: uuid('clinic_id').references(() => clinicMirror.clinic_id),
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
  drug_classes: text('drug_classes')
    .array()
    .notNull()
    .default(sql`'{}'`),
  /** The medicine list's own code for the brand (T-057). */
  cdci_code: text('cdci_code').unique(),
  /** The name on the pack, when brand_name also carries a strength or form. */
  product_name: text('product_name'),
  /** false = in an earlier medicine list, not in the live one. */
  listed: boolean('listed').notNull().default(true),
  brand_key: text('brand_key').generatedAlwaysAs(sql`app.drug_key(brand_name)`),
  base_key: text('base_key').generatedAlwaysAs(
    sql`regexp_replace(app.drug_key(coalesce(product_name, brand_name)), '[0-9]+', '', 'g')`,
  ),
  brand_phonetic: text('brand_phonetic').generatedAlwaysAs(
    sql`app.drug_phonetic(coalesce(product_name, brand_name))`,
  ),
  created_at: createdAt(),
  updated_at: updatedAt(),
});

// ───────────── Medicine lists and pharmacist signatures (T-057) ─────────────

/** What a registered pharmacist signed for one substance. Rows are only ever added. */
export const saltReviews = pgTable('salt_reviews', {
  id: id(),
  salt: text('salt')
    .notNull()
    .references(() => salts.name),
  /** NULL = left open. */
  schedule: text('schedule', { enum: SIGNED_SCHEDULES }),
  schedule_source: text('schedule_source'),
  /** NULL = left open; empty = signed as no allergy group. */
  allergy_groups: text('allergy_groups').array(),
  allergy_words: text('allergy_words')
    .array()
    .notNull()
    .default(sql`'{}'`),
  allergy_source: text('allergy_source'),
  dose_reviewed: boolean('dose_reviewed').notNull(),
  max_daily_mg: numeric('max_daily_mg', { mode: 'number' }),
  dose_source: text('dose_source'),
  same_as: text('same_as').references(() => salts.name),
  same_as_source: text('same_as_source'),
  same_strength: boolean('same_strength'),
  pharmacist_name: text('pharmacist_name').notNull(),
  pharmacist_reg_no: text('pharmacist_reg_no').notNull(),
  signed_on: date('signed_on').notNull(),
  recorded_by: uuid('recorded_by').notNull(),
  created_at: createdAt(),
});

export const drugLists = pgTable('drug_lists', {
  id: uuid('id').primaryKey(),
  /** `before` = a copy of what was live before the first upload. */
  kind: text('kind', { enum: DRUG_LIST_KINDS }).notNull(),
  release: text('release').notNull(),
  status: text('status', { enum: DRUG_LIST_STATUSES }).notNull(),
  brand_count: integer('brand_count').notNull(),
  left_out_count: integer('left_out_count').notNull().default(0),
  uploaded_by: uuid('uploaded_by'),
  uploaded_at: tz('uploaded_at').notNull().defaultNow(),
  activated_by: uuid('activated_by'),
  activated_at: tz('activated_at'),
});

export const drugListRows = pgTable(
  'drug_list_rows',
  {
    list_id: uuid('list_id')
      .notNull()
      .references(() => drugLists.id, { onDelete: 'cascade' }),
    brand_name: text('brand_name').notNull(),
    brand_key: text('brand_key')
      .notNull()
      .generatedAlwaysAs(sql`app.drug_key(brand_name)`),
    product_name: text('product_name'),
    cdci_code: text('cdci_code'),
    generic_salt: text('generic_salt').notNull(),
    strength: text('strength'),
    dosage_form: text('dosage_form'),
    manufacturer: text('manufacturer'),
    ingredients: jsonb('ingredients').$type<DrugIngredient[]>().notNull(),
    source: text('source', { enum: DRUG_SOURCES }).notNull().default('cdci'),
    schedule: text('schedule', { enum: DRUG_SCHEDULES }),
    drug_classes: text('drug_classes')
      .array()
      .notNull()
      .default(sql`'{}'`),
  },
  (t) => [primaryKey({ columns: [t.list_id, t.brand_key] })],
);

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
  doctor_id: uuid('doctor_id').notNull(),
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
  clinic_id: uuid('clinic_id').references(() => clinicMirror.clinic_id),
  actor_user_id: uuid('actor_user_id'),
  action: text('action').notNull(),
  entity_type: text('entity_type').notNull(),
  entity_id: uuid('entity_id'),
  metadata: jsonb('metadata').notNull().default({}),
  occurred_at: tz('occurred_at').notNull().defaultNow(),
});

// ───────────── Clinic settings (patient 0009, T-009) ─────────────

export const PRACTICE_TYPES = ['solo', 'polyclinic', 'specialty'] as const;

export interface LetterheadSettings {
  mode: 'blank' | 'preprinted';
  paper_size: 'A4' | 'A5';
  top_margin_mm: number;
  bottom_margin_mm: number;
  left_margin_mm?: number;
}

export const clinicSettings = pgTable('clinic_settings', {
  clinic_id: uuid('clinic_id')
    .primaryKey()
    .references(() => clinicMirror.clinic_id),
  practice_type: text('practice_type', { enum: PRACTICE_TYPES }).notNull().default('solo'),
  phone: text('phone'),
  letterhead: jsonb('letterhead')
    .$type<LetterheadSettings>()
    .notNull()
    .default({ mode: 'blank', paper_size: 'A4', top_margin_mm: 28, bottom_margin_mm: 24 }),
  /** Retired by patient 0021. See ownerRegistrations. */
  owner_doctor_profile: jsonb('owner_doctor_profile'),
  settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
  updated_at: updatedAt(),
});

// ───────────── Feature settings, and each owner's registration (patient 0021) ─────────────

/** Read through clinicSettings() from @clinic-os/dock-sdk/server, which checks every value. */
export const dockSettings = pgTable(
  'dock_settings',
  {
    clinic_id: clinicId(),
    dock_id: text('dock_id').notNull(),
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
    updated_by: uuid('updated_by').notNull(),
    updated_at: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.clinic_id, t.dock_id, t.key] })],
);

/** An owner's own DoctorProfile. A doctor's is on their membership in the control plane. */
export const ownerRegistrations = pgTable(
  'owner_registrations',
  {
    clinic_id: clinicId(),
    user_id: uuid('user_id').notNull(),
    doctor_profile: jsonb('doctor_profile').notNull(),
    updated_at: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.clinic_id, t.user_id] })],
);

/** The letterhead one owner's or doctor's prescriptions print on (patient 0037). */
export const doctorLetterheads = pgTable(
  'doctor_letterheads',
  {
    clinic_id: clinicId(),
    user_id: uuid('user_id').notNull(),
    letterhead: jsonb('letterhead').$type<LetterheadSettings>().notNull(),
    updated_at: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.clinic_id, t.user_id] })],
);

// ───────────── Object storage (patient 0010, T-029) ─────────────
// AES-256-GCM ciphertext written by @clinic-os/station/storage createPostgresStorage(). Use that
// adapter, never these tables directly: it encrypts, checks the key rules and enforces the caps.

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => 'bytea',
});

const storageColumns = () => ({
  clinic_id: clinicId(),
  key: text('key').notNull(),
  content_type: text('content_type').notNull(),
  size: integer('size').notNull(),
  ciphertext: bytea('ciphertext').notNull(),
  created_at: createdAt(),
  updated_at: updatedAt(),
});

/** Durable files (Rx PDFs, signatures): every key except clinics/<id>/audio/…; backed up. */
export const storageObjects = pgTable('storage_objects', storageColumns(), (t) => [
  primaryKey({ columns: [t.clinic_id, t.key] }),
]);

/** Raw audio only (clinics/<id>/audio/…): wiped within 5 minutes, rows never backed up. */
export const storageTransient = pgTable('storage_transient', storageColumns(), (t) => [
  primaryKey({ columns: [t.clinic_id, t.key] }),
]);

// ───────────── Rx share tokens (patient 0011, T-024) ─────────────

export interface RxShareDoctorMeta {
  name?: string | null;
  qualifications?: string[];
  registration_number?: string | null;
  council?: string | null;
}

export const rxShareTokens = pgTable('rx_share_tokens', {
  id: id(),
  clinic_id: clinicId(),
  prescription_id: uuid('prescription_id')
    .notNull()
    .references(() => prescriptions.id, { onDelete: 'cascade' }),
  patient_id: uuid('patient_id').notNull(),
  token_hash: text('token_hash').notNull().unique(),
  pin_hash: text('pin_hash').notNull(),
  pdf_storage_key: text('pdf_storage_key').notNull(),
  language: text('language', { enum: values(LanguageSchema.options) })
    .notNull()
    .default('en'),
  clinic_name: text('clinic_name').notNull().default(''),
  doctor_meta: jsonb('doctor_meta').$type<RxShareDoctorMeta>().notNull().default({}),
  failed_attempts: integer('failed_attempts').notNull().default(0),
  locked_until: tz('locked_until'),
  expires_at: tz('expires_at')
    .notNull()
    .default(sql`(now() + interval '30 days')`),
  created_by: uuid('created_by').notNull(),
  created_at: createdAt(),
  last_accessed_at: tz('last_accessed_at'),
});

// ───────────── WhatsApp messages (patient 0023, T-053) ─────────────

export const whatsappClinics = pgTable('whatsapp_clinics', {
  clinic_id: uuid('clinic_id')
    .primaryKey()
    .references(() => clinicMirror.clinic_id),
  clinic_name: text('clinic_name').notNull(),
  enabled: boolean('enabled').notNull().default(false),
  monthly_limit: integer('monthly_limit').notNull(),
  updated_at: tz('updated_at').notNull().defaultNow(),
});

export const whatsappMessages = pgTable('whatsapp_messages', {
  id: id(),
  clinic_id: clinicId(),
  patient_id: uuid('patient_id').notNull(),
  kind: text('kind', {
    enum: ['rx_ready', 'followup_reminder', 'appointment_reminder', 'lab_ready'],
  }).notNull(),
  entity_id: uuid('entity_id').notNull(),
  language: text('language', { enum: values(LanguageSchema.options) }).notNull(),
  details: jsonb('details').$type<{ date?: string; time?: string }>().notNull().default({}),
  idempotency_key: text('idempotency_key').notNull(),
  status: text('status', {
    enum: ['waiting', 'sending', 'sent', 'delivered', 'read', 'failed'],
  }).notNull(),
  reason: text('reason'),
  attempts: integer('attempts').notNull().default(0),
  next_attempt_at: tz('next_attempt_at').notNull().defaultNow(),
  provider_message_id: text('provider_message_id').unique(),
  provider_user_id: text('provider_user_id'),
  created_by: uuid('created_by'),
  created_at: createdAt(),
  sent_at: tz('sent_at'),
  updated_at: tz('updated_at').notNull().defaultNow(),
});

export const whatsappOptOuts = pgTable('whatsapp_opt_outs', {
  phone: text('phone').primaryKey(),
  opted_out_at: tz('opted_out_at').notNull().defaultNow(),
});

/** Every patient-DB table, keyed by its SQL name (drift, isolation and placement tests). */
export const patientTables = {
  clinic_mirror: clinicMirror,
  clinic_docks_cache: clinicDocksCache,
  clinic_members_cache: clinicMembersCache,
  patients,
  consents,
  encounters,
  prescriptions,
  salts,
  allergy_groups: allergyGroups,
  salt_reviews: saltReviews,
  drug_lists: drugLists,
  drug_list_rows: drugListRows,
  drugs_master: drugsMaster,
  alias_phonetics: aliasPhonetics,
  doctor_formulary: doctorFormulary,
  event_outbox: eventOutbox,
  audit_logs: auditLogs,
  clinic_settings: clinicSettings,
  dock_settings: dockSettings,
  owner_registrations: ownerRegistrations,
  doctor_letterheads: doctorLetterheads,
  storage_objects: storageObjects,
  storage_transient: storageTransient,
  rx_share_tokens: rxShareTokens,
  whatsapp_clinics: whatsappClinics,
  whatsapp_messages: whatsappMessages,
  whatsapp_opt_outs: whatsappOptOuts,
} as const;
