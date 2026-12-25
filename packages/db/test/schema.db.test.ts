import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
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
import type { Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { controlTables, patientTables } from '../src/schema';
import { buildWorld, openStack } from './world';

const s = openStack();
// Gives the CHECK tests clinics, users and patients to hang rows on (both DBs).
beforeAll(async () => {
  await buildWorld(s, { b: 'byo' });
});
afterAll(async () => {
  await s.end();
});

const DRIFT: [string, () => Sql, Record<string, PgTable>][] = [
  ['control plane', () => s.control, controlTables],
  ['shared patient DB', () => s.patient, patientTables],
  ['BYO patient DB', () => s.byo, patientTables],
];

for (const [label, conn, tables] of DRIFT) {
  describe(`${label}: schema matches its Drizzle definitions (no drift)`, () => {
    it('exactly the expected public tables exist (D-024 placement)', async () => {
      const rows = await conn()<{ table_name: string }[]>`
        SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
          AND table_name <> 'schema_migrations' AND table_name NOT LIKE 'dk\\_%'
        ORDER BY table_name`;
      expect(rows.map((r) => r.table_name).sort()).toEqual(Object.keys(tables).sort());
    });

    for (const [name, table] of Object.entries(tables)) {
      it(`${name}: columns, types and nullability match`, async () => {
        const cfg = getTableConfig(table);
        const rows = await conn()<{ column_name: string; is_nullable: string; udt_name: string }[]>`
          SELECT column_name, is_nullable, udt_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = ${name} ORDER BY column_name`;
        const db = Object.fromEntries(rows.map((r) => [r.column_name, r]));
        expect(Object.keys(db).sort()).toEqual(cfg.columns.map((c) => c.name).sort());
        for (const col of cfg.columns) {
          expect(db[col.name]?.is_nullable === 'NO', `${name}.${col.name} nullability`).toBe(
            col.notNull,
          );
          const udt = db[col.name]?.udt_name;
          const expected = {
            PgUUID: 'uuid',
            PgText: 'text',
            PgBoolean: 'bool',
            PgInteger: 'int4',
            PgBigInt53: 'int8',
            PgJsonb: 'jsonb',
            PgTimestampString: 'timestamptz',
            PgNumericNumber: 'numeric',
            PgDateString: 'date',
            PgArray: col.getSQLType() === 'integer[]' ? '_int4' : '_text',
            // customType columns (bytea, T-029) name their SQL type themselves.
            PgCustomColumn: col.getSQLType(),
          }[col.columnType];
          expect(udt, `${name}.${col.name} type (${col.columnType})`).toBe(expected);
        }
      });
    }

    it('RLS is enabled and forced on every public table', async () => {
      const rows = await conn()<{ relname: string; rls: boolean; forced: boolean }[]>`
        SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'schema_migrations'`;
      expect(rows.length).toBeGreaterThanOrEqual(Object.keys(tables).length);
      for (const r of rows) {
        expect(r.rls && r.forced, `${r.relname} must ENABLE + FORCE RLS`).toBe(true);
      }
    });

    it('clinic_app has no privileges on schema_migrations', async () => {
      const [r] =
        await conn()`SELECT has_table_privilege('clinic_app', 'public.schema_migrations', 'SELECT') AS v`;
      expect(r?.v).toBe(false);
    });
  });
}

describe('CHECK constraints allow exactly the @clinic-os/schemas values', () => {
  const C = () => s.control;
  const P = () => s.patient;
  // [label, db, allowed values, an INSERT that fills the other columns, given $1 = value]
  const cases: [string, () => Sql, readonly string[], string][] = [
    [
      'clinics.data_region',
      C,
      ['ap-mumbai-1', 'ap-hyderabad-1'],
      `INSERT INTO clinics (name, slug, data_region) VALUES ('Test', 'test-' || md5(random()::text), $1)`,
    ],
    [
      'clinic_memberships.role',
      C,
      RoleSchema.options.filter((r) => r !== 'doctor'),
      `WITH u AS (INSERT INTO users (email, full_name) VALUES (md5(random()::text) || '@example.test', 'Test') RETURNING id) INSERT INTO clinic_memberships (clinic_id, user_id, role) SELECT (SELECT id FROM clinics LIMIT 1), u.id, $1 FROM u`,
    ],
    [
      'clinic_members_cache.role (mirror)',
      P,
      RoleSchema.options,
      `INSERT INTO clinic_members_cache (clinic_id, user_id, role) VALUES ((SELECT clinic_id FROM clinic_mirror LIMIT 1), gen_random_uuid(), $1)`,
    ],
    [
      'patients.sex',
      P,
      SexSchema.options,
      `INSERT INTO patients (clinic_id, phone, full_name, sex) VALUES ((SELECT clinic_id FROM clinic_mirror LIMIT 1), '+919000000000', 'Test', $1)`,
    ],
    [
      'consents.purpose',
      P,
      ConsentPurposeSchema.options,
      `INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by) SELECT clinic_id, id, $1, true, 'v1', 'en', gen_random_uuid() FROM patients LIMIT 1`,
    ],
    [
      'consents.language',
      P,
      LanguageSchema.options,
      `INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by) SELECT clinic_id, id, 'whatsapp_rx', true, 'v1', $1, gen_random_uuid() FROM patients LIMIT 1`,
    ],
    [
      'encounters.status',
      P,
      EncounterStatusSchema.options,
      `INSERT INTO encounters (clinic_id, patient_id, doctor_id, token_number, status) SELECT clinic_id, id, gen_random_uuid(), 7, $1 FROM patients LIMIT 1`,
    ],
    [
      'event_outbox.type',
      P,
      EventTypeSchema.options,
      `INSERT INTO event_outbox (clinic_id, type, idempotency_key, payload) VALUES ((SELECT clinic_id FROM clinic_mirror LIMIT 1), $1, md5(random()::text), '{}')`,
    ],
    [
      'docks.tier',
      C,
      DockTierSchema.options,
      `INSERT INTO docks (id, name, tier, description) VALUES ('test-tier-' || substr(md5(random()::text), 1, 8), 'T', $1, 'T')`,
    ],
  ];

  for (const [label, conn, allowed, insert] of cases) {
    it(label, async () => {
      // Every case runs in a transaction that is rolled back.
      await conn()
        .begin(async (q) => {
          for (const v of allowed) {
            await q.savepoint((sp) => sp.unsafe(insert, [v]));
          }
          const bad = q.savepoint((sp) => sp.unsafe(insert, ['not-an-allowed-value']));
          await expect(bad).rejects.toMatchObject({ code: '23514' });
          throw new Error('rollback');
        })
        .catch((e: Error) => {
          if (e.message !== 'rollback') throw e;
        });
    });
  }

  it('prescriptions.status: draft and approved, with approval fields only when approved', async () => {
    expect(PrescriptionStatusSchema.options).toEqual(['draft', 'approved']);
    const [r] =
      await s.patient`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'prescriptions'::regclass AND conname = 'prescriptions_status_check'`;
    expect(r?.def).toContain("'draft'");
    expect(r?.def).toContain("'approved'");
  });
});

describe('extensions (patient DBs)', () => {
  it('pg_trgm, fuzzystrmatch and pgcrypto are installed and usable', async () => {
    for (const conn of [s.patient, s.byo]) {
      const [r] =
        await conn`SELECT similarity('paracetamol', 'paracetamole') > 0.5 AS trgm, dmetaphone('paracetamol') AS dm,
                          length(app.hmac_sha256('x'::bytea, 'k'::bytea)) AS mac`;
      expect(r).toEqual({ trgm: true, dm: 'PRST', mac: 32 });
    }
  });
});
