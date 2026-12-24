import {
  ClinicSchema,
  ConsentSchema,
  EncounterSchema,
  MembershipSchema,
  PatientSchema,
  PrescriptionSchema,
  UserSchema,
} from '@clinic-os/schemas';
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { DB_PACKAGE, DEV_DATABASE_URL, DEV_PATIENT_DATABASE_URL, POSTGRES_MAJOR } from './index';
import { isLoopbackUrl } from './dev';
import {
  clinicMemberships,
  clinics,
  consents,
  encounters,
  patients,
  prescriptions,
  users,
} from './schema';

/*
 * Column names and allowed values must match @clinic-os/schemas exactly (T-005 acceptance).
 * No database needed: compares the Zod contracts with the Drizzle tables. The DB tests then
 * check Drizzle against the real migrated tables.
 */

const pairs: [string, { shape: Record<string, unknown> }, PgTable][] = [
  ['clinics', ClinicSchema, clinics],
  ['users', UserSchema, users],
  ['clinic_memberships', MembershipSchema, clinicMemberships],
  ['patients', PatientSchema, patients],
  ['consents', ConsentSchema, consents],
  ['encounters', EncounterSchema, encounters],
  ['prescriptions', PrescriptionSchema, prescriptions],
];

describe('Drizzle tables match @clinic-os/schemas', () => {
  for (const [name, zod, table] of pairs) {
    it(`${name}: every contract field is a column with the same name`, () => {
      const cols = new Set(getTableConfig(table).columns.map((c) => c.name));
      const missing = Object.keys(zod.shape).filter((k) => !cols.has(k));
      expect(missing).toEqual([]);
    });

    it(`${name}: enum columns allow exactly the contract values`, () => {
      for (const col of getTableConfig(table).columns) {
        const field = zod.shape[col.name] as
          | {
              options?: readonly unknown[];
              unwrap?: () => { options?: readonly unknown[] };
              value?: unknown;
            }
          | undefined;
        if (!field || col.enumValues === undefined || col.enumValues.length === 0) continue;
        const options =
          field.options ??
          field.unwrap?.().options ??
          (field.value !== undefined ? [field.value] : undefined);
        expect(options, `${name}.${col.name}`).toBeDefined();
        expect([...col.enumValues].sort(), `${name}.${col.name}`).toEqual(
          [...(options ?? [])].sort(),
        );
      }
    });
  }

  it('only the auth/bookkeeping columns exist beyond the contracts', () => {
    const extra = (table: PgTable, zod: { shape: Record<string, unknown> }) =>
      getTableConfig(table)
        .columns.map((c) => c.name)
        .filter((c) => !(c in zod.shape));
    // two_factor_enabled: Better Auth twoFactor plugin (T-009), server-only.
    expect(extra(users, UserSchema).sort()).toEqual([
      'email_verified',
      'image',
      'two_factor_enabled',
      'updated_at',
    ]);
    expect(extra(patients, PatientSchema)).toEqual([]);
    // address: T-074. BYO patient DB routing (T-018): server-only. Neither is in ClinicSchema.
    expect(extra(clinics, ClinicSchema).sort()).toEqual([
      'address',
      'patient_db_region_note',
      'patient_db_url_enc',
      'patient_db_verified_at',
    ]);
    expect(extra(encounters, EncounterSchema)).toEqual([]);
    expect(extra(prescriptions, PrescriptionSchema)).toEqual([]);
    expect(extra(consents, ConsentSchema)).toEqual([]);
    expect(extra(clinicMemberships, MembershipSchema)).toEqual([]);
  });
});

describe('@clinic-os/db constants', () => {
  it('names the package and pins Postgres 16', () => {
    expect(DB_PACKAGE).toBe('@clinic-os/db');
    expect(POSTGRES_MAJOR).toBe(16);
  });

  it('dev URL points at loopback only, and the loopback guard rejects remote hosts', () => {
    expect(DEV_DATABASE_URL).toMatch(/@127\.0\.0\.1:5432\//);
    expect(isLoopbackUrl(DEV_DATABASE_URL)).toBe(true);
    expect(DEV_PATIENT_DATABASE_URL).toMatch(/@127\.0\.0\.1:5434\//);
    expect(isLoopbackUrl(DEV_PATIENT_DATABASE_URL)).toBe(true);
    expect(isLoopbackUrl('postgres://u:p@localhost:5432/x')).toBe(true);
    expect(isLoopbackUrl('postgres://u:p@db.internal:5432/x')).toBe(false);
    expect(isLoopbackUrl('postgres://u:p@10.0.0.5:5432/x')).toBe(false);
  });
});
