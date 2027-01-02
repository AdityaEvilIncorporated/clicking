import { randomUUID } from 'node:crypto';
import type { Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asRole,
  attempt,
  buildWorld,
  deniedOrNoop,
  openStack,
  type PatientTarget,
  type World,
} from './world';

/*
 * Cross-clinic isolation (AGENTS A1.2, T-005), on BOTH databases of the D-024 topology (T-018):
 * signed in as Clinic A's OWNER (the most privileged clinic role), nothing in Clinic B can be
 * read, inserted, updated or deleted, on every clinic-scoped table of the control plane and of a
 * patient DB. The patient suite runs twice: in the shared patient DB and in a BYO patient DB.
 * Every attempt is checked twice: as clinic_app (refused or 0 rows) and afterwards as the owner
 * (Clinic B's rows are byte-for-byte unchanged).
 */

const s = openStack();
/** Both clinics in the shared patient DB, and two more clinics both in the BYO DB. */
const worlds: Record<PatientTarget, World> = {} as Record<PatientTarget, World>;
let w: World;

afterAll(async () => {
  await s.end();
});

beforeAll(async () => {
  worlds.patient = await buildWorld(s);
  w = worlds.patient;
  worlds.byo = await buildWorld(s, { b: 'byo' });
  // Put A of the second world in the BYO DB too: same-DB isolation inside the BYO database.
  const { makeClinic } = await import('./world');
  worlds.byo = { ...worlds.byo, a: await makeClinic(s, 'A', 7, 'byo') };
});

interface TableCase {
  table: string;
  /** A column list + values for a row claiming to belong to Clinic B (valid in every other way). */
  insertB: (w: World) => { cols: string[]; vals: unknown[] };
  /** Column that a harmless UPDATE rewrites to itself. */
  touch: string;
}

/** Patient-DB tables (D-024). */
const PATIENT_TABLES: TableCase[] = [
  {
    table: 'patients',
    insertB: (x) => ({
      cols: ['clinic_id', 'phone', 'full_name'],
      vals: [x.b.clinicId, '+919000099999', 'Test Intruder'],
    }),
    touch: 'full_name',
  },
  {
    table: 'consents',
    insertB: (x) => ({
      cols: [
        'clinic_id',
        'patient_id',
        'purpose',
        'granted',
        'notice_version',
        'language',
        'recorded_by',
      ],
      vals: [x.b.clinicId, x.b.patientId, 'whatsapp_rx', true, '2026-12-v1', 'en', x.a.ownerId],
    }),
    touch: 'granted',
  },
  {
    table: 'encounters',
    insertB: (x) => ({
      cols: ['clinic_id', 'patient_id', 'token_number', 'status', 'queue_position'],
      vals: [x.b.clinicId, x.b.patientId, 99, 'waiting', 1],
    }),
    touch: 'token_number',
  },
  {
    table: 'prescriptions',
    insertB: (x) => ({
      cols: ['clinic_id', 'encounter_id', 'version', 'status', 'structured_rx'],
      vals: [x.b.clinicId, x.b.encounterId, 99, 'draft', { medications: [] }],
    }),
    touch: 'structured_rx',
  },
  {
    table: 'event_outbox',
    insertB: (x) => ({
      cols: ['clinic_id', 'type', 'idempotency_key', 'payload'],
      vals: [
        x.b.clinicId,
        'encounter.created',
        'intruder-key-0001',
        { encounter_id: x.b.encounterId },
      ],
    }),
    touch: 'attempts',
  },
  {
    table: 'audit_logs',
    insertB: (x) => ({
      cols: ['clinic_id', 'actor_user_id', 'action', 'entity_type'],
      vals: [x.b.clinicId, x.a.ownerId, 'test.intrude', 'patient'],
    }),
    touch: 'action',
  },
  {
    table: 'drugs_master',
    insertB: (x) => ({
      cols: ['clinic_id', 'brand_name', 'generic_salt', 'source'],
      vals: [x.b.clinicId, 'Testcillin', 'testcillin', 'custom'],
    }),
    touch: 'brand_name',
  },
  {
    table: 'doctor_formulary',
    insertB: (x) => ({
      cols: ['clinic_id', 'doctor_id', 'drug_id'],
      vals: [x.b.clinicId, x.b.ownerId, x.b.drugId],
    }),
    touch: 'use_count',
  },
  // T-029: encrypted object storage. Rows are valid in every other way (key under B's prefix,
  // ciphertext of the right shape), so a refusal can only come from RLS.
  ...(['storage_objects', 'storage_transient'] as const).map((table): TableCase => ({
    table,
    insertB: (x) => ({
      cols: ['clinic_id', 'key', 'content_type', 'size', 'ciphertext'],
      vals: [
        x.b.clinicId,
        `clinics/${x.b.clinicId}/${table === 'storage_transient' ? 'audio' : 'rx'}/intruder.bin`,
        'application/octet-stream',
        1,
        Buffer.concat([Buffer.from([1]), Buffer.alloc(29)]),
      ],
    }),
    touch: 'content_type',
  })),
  {
    table: 'clinic_settings',
    insertB: (x) => ({
      cols: ['clinic_id', 'practice_type'],
      vals: [x.b.clinicId, 'polyclinic'],
    }),
    touch: 'practice_type',
  },
  {
    table: 'dock_settings',
    insertB: (x) => ({
      cols: ['clinic_id', 'dock_id', 'key', 'value', 'updated_by'],
      vals: [x.b.clinicId, 'billing', 'upi_vpa', { intruder: true }, x.a.ownerId],
    }),
    touch: 'value',
  },
  {
    table: 'owner_registrations',
    insertB: (x) => ({
      cols: ['clinic_id', 'user_id', 'doctor_profile'],
      vals: [x.b.clinicId, x.a.ownerId, {}],
    }),
    touch: 'doctor_profile',
  },
  {
    table: 'doctor_letterheads',
    insertB: (x) => ({
      cols: ['clinic_id', 'user_id', 'letterhead'],
      vals: [x.b.clinicId, x.a.ownerId, {}],
    }),
    touch: 'letterhead',
  },
  {
    table: 'rx_share_tokens',
    insertB: (x) => ({
      cols: [
        'clinic_id',
        'prescription_id',
        'patient_id',
        'token_hash',
        'pin_hash',
        'pdf_storage_key',
        'language',
        'created_by',
      ],
      vals: [
        x.b.clinicId,
        x.b.approvedPrescriptionId,
        x.b.patientId,
        'f'.repeat(64),
        'pbkdf2_sha256$60000$11111111111111111111111111111111$2222222222222222222222222222222222222222222222222222222222222222',
        `clinics/${x.b.clinicId}/rx/${x.b.approvedPrescriptionId}/v1.pdf`,
        'en',
        x.a.ownerId,
      ],
    }),
    touch: 'language',
  },
  {
    table: 'whatsapp_messages',
    insertB: (x) => ({
      cols: [
        'clinic_id',
        'patient_id',
        'kind',
        'entity_id',
        'language',
        'idempotency_key',
        'status',
      ],
      vals: [
        x.b.clinicId,
        x.b.patientId,
        'rx_ready',
        x.b.approvedPrescriptionId,
        'en',
        'intruder-key-0001',
        'waiting',
      ],
    }),
    touch: 'language',
  },
];

/** Control-plane tables with a clinic_id (D-024). */
const CONTROL_TABLES: TableCase[] = [
  {
    table: 'usage_meters',
    insertB: (x) => ({
      cols: ['clinic_id', 'dock_id', 'meter_key', 'period_start'],
      vals: [x.b.clinicId, 'reception-queue', 'intruder', '2026-12-01'],
    }),
    touch: 'used',
  },
  {
    table: 'clinic_memberships',
    insertB: (x) => ({
      cols: ['clinic_id', 'user_id', 'role'],
      vals: [x.b.clinicId, x.a.ownerId, 'owner'],
    }),
    touch: 'active',
  },
  {
    table: 'clinic_subscriptions',
    insertB: (x) => ({
      cols: ['clinic_id', 'plan_id', 'status'],
      vals: [x.b.clinicId, x.planId, 'cancelled'],
    }),
    touch: 'status',
  },
  {
    table: 'clinic_deals',
    insertB: (x) => ({
      cols: [
        'clinic_id',
        'version',
        'name',
        'billing_period',
        'amount_paise',
        'gst',
        'features',
        'starts_on',
        'created_by',
      ],
      vals: [x.b.clinicId, 99, 'intruder', 'monthly', 0, 'extra', {}, '2026-12-01', x.a.ownerId],
    }),
    touch: 'name',
  },
  {
    table: 'clinic_autopays',
    insertB: (x) => ({
      cols: [
        'clinic_id',
        'provider',
        'live',
        'amount_paise',
        'max_paise',
        'billing_period',
        'first_charge_on',
        'created_by',
      ],
      vals: [x.b.clinicId, 'fake', false, 100, 100, 'monthly', '2026-12-01', x.a.ownerId],
    }),
    touch: 'amount_paise',
  },
  {
    table: 'clinic_autopay_charges',
    insertB: (x) => ({
      cols: [
        'clinic_id',
        'autopay_id',
        'period_from',
        'period_to',
        'charge_on',
        'amount_paise',
        'status',
      ],
      vals: [x.b.clinicId, randomUUID(), '2026-12-01', '2027-01-01', '2026-12-01', 100, 'planned'],
    }),
    touch: 'amount_paise',
  },
  {
    table: 'clinic_agreement_requests',
    insertB: (x) => ({
      cols: [
        'clinic_id',
        'price_fixed_months',
        'medicine_details_signed',
        'must_agree_first',
        'asked_by',
      ],
      vals: [x.b.clinicId, 12, false, false, x.a.ownerId],
    }),
    touch: 'price_fixed_months',
  },
  {
    table: 'clinic_agreements',
    insertB: (x) => ({
      cols: [
        'clinic_id',
        'request_id',
        'deal_id',
        'text_version',
        'document',
        'sha256',
        'user_id',
        'email',
        'full_name',
        'clinic_address',
      ],
      vals: [
        x.b.clinicId,
        randomUUID(),
        randomUUID(),
        'test-v1',
        {},
        '0'.repeat(64),
        x.a.ownerId,
        'owner@example.test',
        'Test Owner',
        'Test Street 1',
      ],
    }),
    touch: 'full_name',
  },
  {
    table: 'clinic_online_payments',
    insertB: (x) => ({
      cols: ['clinic_id', 'provider', 'live', 'amount_paise'],
      vals: [x.b.clinicId, 'fake', false, 100],
    }),
    touch: 'amount_paise',
  },
  {
    table: 'clinic_dock_overrides',
    insertB: (x) => ({
      cols: ['clinic_id', 'dock_id', 'enabled', 'source'],
      vals: [x.b.clinicId, 'quick-dictate', true, 'override'],
    }),
    touch: 'enabled',
  },
  {
    table: 'dock_requests',
    insertB: (x) => ({
      cols: ['clinic_id', 'dock_id', 'requested_by', 'status'],
      vals: [x.b.clinicId, 'appointments', x.a.ownerId, 'open'],
    }),
    touch: 'note',
  },
  {
    table: 'support_submissions',
    insertB: (x) => ({
      cols: [
        'kind',
        'clinic_id',
        'user_id',
        'reporter_role',
        'reporter_name',
        'category',
        'subject',
        'message',
      ],
      vals: [
        'problem',
        x.b.clinicId,
        x.a.ownerId,
        'owner',
        'Test Intruder',
        'bug',
        'Intruder',
        'Intruder',
      ],
    }),
    touch: 'subject',
  },
  {
    table: 'feature_flags',
    insertB: (x) => ({
      cols: ['clinic_id', 'key', 'enabled'],
      vals: [x.b.clinicId, 'intruder.flag', true],
    }),
    touch: 'enabled',
  },
  {
    table: 'scribe_eval_runs',
    insertB: (x) => ({
      cols: [
        'clinic_id',
        'dataset',
        'provider',
        'ai_mode',
        'cases',
        'tp',
        'fp',
        'fn',
        'predicted_rows',
        'hallucinated_rows',
        'pipeline_version',
      ],
      vals: [
        x.b.clinicId,
        'owner_clips',
        'vertex',
        'vertex_mumbai',
        30,
        60,
        0,
        0,
        60,
        0,
        'intruder',
      ],
    }),
    touch: 'cases',
  },
  {
    table: 'clinic_scribe_settings',
    insertB: (x) => ({ cols: ['clinic_id', 'live'], vals: [x.b.clinicId, false] }),
    touch: 'live',
  },
  {
    table: 'clinic_invites',
    insertB: (x) => ({
      cols: ['clinic_id', 'email', 'full_name', 'role', 'invited_by'],
      vals: [x.b.clinicId, 'intruder@example.test', 'Intruder', 'nurse', x.a.ownerId],
    }),
    touch: 'full_name',
  },
];

/** Mirror/sync tables: clinic_app has no privilege on them at all (definer functions only). */
const NO_APP_ACCESS = {
  patient: ['clinic_docks_cache', 'clinic_members_cache', 'clinic_mirror', 'whatsapp_clinics'],
  control: [
    'clinic_bills',
    'clinic_invite_emails',
    'clinic_sync_state',
    'clinics_to_open',
    'clinics_to_pay',
  ],
};

/** Only a Super Admin reads or adds these; a clinic sees none of them, not even its own (T-073). */
const ADMIN_ONLY = [
  'clinic_payments',
  'clinic_whatsapp',
  'clinic_autopay_differences',
  'clinic_google_scribe',
  'google_scribe_calls',
  'clinic_check_changes',
];

async function snapshot(owner: Sql, table: string, clinicId: string): Promise<string> {
  const rows = await owner.unsafe(
    `SELECT to_jsonb(t) AS r FROM public.${table} t WHERE clinic_id = $1 ORDER BY to_jsonb(t)::text`,
    [clinicId],
  );
  return JSON.stringify(rows.map((r) => r.r));
}

async function clinicIdTables(owner: Sql): Promise<string[]> {
  // dk_<dock>_* tables are covered by each dock's own isolation test and the check below.
  const rows = await owner<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'clinic_id' AND table_name NOT LIKE 'dk\\_%'
    ORDER BY table_name`;
  return rows.map((r) => r.table_name).sort();
}

function suite(
  label: string,
  cases: TableCase[],
  world: () => World,
  owner: () => Sql,
  app: () => Sql,
) {
  for (const tc of cases) {
    describe(`${label}: ${tc.table}`, () => {
      const asA = () => ({ userId: world().a.ownerId, clinicId: world().a.clinicId });

      it('has Clinic B rows to protect, and A can see its own', async () => {
        const [bRows] = await owner().unsafe(
          `SELECT count(*)::int AS n FROM public.${tc.table} WHERE clinic_id = $1`,
          [world().b.clinicId],
        );
        expect(bRows?.n).toBeGreaterThan(0);
        const own = await asRole(app(), asA(), (q) =>
          q.unsafe(`SELECT count(*)::int AS n FROM public.${tc.table} WHERE clinic_id = $1`, [
            world().a.clinicId,
          ]),
        );
        expect(own[0]?.n).toBeGreaterThan(0);
      });

      it('cannot read B rows', async () => {
        const res = await asRole(app(), asA(), async (q) => ({
          byId: await q.unsafe(
            `SELECT count(*)::int AS n FROM public.${tc.table} WHERE clinic_id = $1`,
            [world().b.clinicId],
          ),
          all: await q.unsafe(
            `SELECT count(*)::int AS n FROM public.${tc.table} WHERE clinic_id IS DISTINCT FROM $1`,
            [world().a.clinicId],
          ),
        }));
        expect(res.byId[0]?.n).toBe(0);
        // Only shared global rows (clinic_id NULL) may show up besides A's own.
        const [globals] = await owner().unsafe(
          `SELECT count(*)::int AS n FROM public.${tc.table} WHERE clinic_id IS NULL`,
        );
        expect(res.all[0]?.n).toBeLessThanOrEqual(globals?.n ?? 0);
      });

      it('cannot insert a row into B', async () => {
        const before = await snapshot(owner(), tc.table, world().b.clinicId);
        const { cols, vals } = tc.insertB(world());
        const placeholders = vals.map((_, i) => `$${i + 1}`).join(', ');
        const r = await asRole(app(), asA(), (q) =>
          attempt(
            q,
            `INSERT INTO public.${tc.table} (${cols.join(', ')}) VALUES (${placeholders})`,
            vals,
          ),
        );
        expect(r.ok).toBe(false);
        expect(r.code).toBe('42501'); // RLS WITH CHECK or missing grant, never a constraint error
        expect(await snapshot(owner(), tc.table, world().b.clinicId)).toBe(before);
      });

      it('cannot update B rows, or move its own rows into B', async () => {
        const beforeB = await snapshot(owner(), tc.table, world().b.clinicId);
        const beforeA = await snapshot(owner(), tc.table, world().a.clinicId);
        const res = await asRole(app(), asA(), async (q) => ({
          touchB: await attempt(
            q,
            `UPDATE public.${tc.table} SET ${tc.touch} = ${tc.touch} WHERE clinic_id = $1`,
            [world().b.clinicId],
          ),
          moveA: await attempt(
            q,
            `UPDATE public.${tc.table} SET clinic_id = $1 WHERE clinic_id = $2`,
            [world().b.clinicId, world().a.clinicId],
          ),
        }));
        expect(deniedOrNoop(res.touchB)).toBe(true);
        expect(deniedOrNoop(res.moveA)).toBe(true);
        expect(await snapshot(owner(), tc.table, world().b.clinicId)).toBe(beforeB);
        expect(await snapshot(owner(), tc.table, world().a.clinicId)).toBe(beforeA);
      });

      it('cannot delete B rows', async () => {
        const before = await snapshot(owner(), tc.table, world().b.clinicId);
        const r = await asRole(app(), asA(), (q) =>
          attempt(q, `DELETE FROM public.${tc.table} WHERE clinic_id = $1`, [world().b.clinicId]),
        );
        expect(deniedOrNoop(r)).toBe(true);
        expect(await snapshot(owner(), tc.table, world().b.clinicId)).toBe(before);
      });
    });
  }
}

/** Dock tables that stay readable, never writable, while their dock is off (T-123). */
const OLD_RECORDS = new Set([
  'dk_vitals_panel_entries',
  'dk_lab_lite_orders',
  'dk_lab_lite_order_items',
  'dk_lab_lite_results',
  'dk_billing_invoices',
  'dk_billing_line_items',
  'dk_billing_payments',
  'dk_billing_refunds',
]);

/** The owner's download reads them, also while the dock is off (T-145). */
const OWNER_DOWNLOAD = new Set([
  'dk_billing_day_closes',
  'dk_billing_cash_outs',
  'dk_fee_tally_entries',
  'dk_fee_tally_day_closes',
  'dk_fee_tally_cash_outs',
  'dk_appointments_bookings',
  'dk_followup_reminders_items',
  'dk_reception_queue_checkins',
  'dk_templates_formulary_templates',
]);

describe('coverage: every clinic-scoped table is in a suite', () => {
  it('control plane', async () => {
    expect(await clinicIdTables(s.control)).toEqual(
      [...CONTROL_TABLES.map((t) => t.table), ...NO_APP_ACCESS.control, ...ADMIN_ONLY].sort(),
    );
  });
  it('shared patient DB and BYO patient DB (same schema)', async () => {
    const expected = [...PATIENT_TABLES.map((t) => t.table), ...NO_APP_ACCESS.patient].sort();
    expect(await clinicIdTables(s.patient)).toEqual(expected);
    expect(await clinicIdTables(s.byo)).toEqual(expected);
  });

  for (const target of ['patient', 'byo'] as const) {
    it(`${target}: every dk_ table (dock migrations) has forced RLS and only the has_dock policy (+ owner, + reading old records)`, async () => {
      const tables = await s.owner(target)<
        {
          relname: string;
          relrowsecurity: boolean;
          relforcerowsecurity: boolean;
          policies: string[];
        }[]
      >`
        SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
               coalesce(array_agg(p.policyname::text ORDER BY p.policyname) FILTER (WHERE p.policyname IS NOT NULL), '{}') AS policies
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          LEFT JOIN pg_policies p ON p.schemaname = n.nspname AND p.tablename = c.relname
         WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname LIKE 'dk\\_%'
         GROUP BY c.relname, c.relrowsecurity, c.relforcerowsecurity`;
      expect(tables.length).toBeGreaterThan(0);
      for (const t of tables) {
        expect(t, t.relname).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
        expect(t.policies, t.relname).toEqual([
          'dock_isolation',
          'migration_owner',
          ...(OLD_RECORDS.has(t.relname) ? ['old_records_read'] : []),
          ...(OWNER_DOWNLOAD.has(t.relname) ? ['owner_download'] : []),
        ]);
      }
    });
  }

  it('a clinic never sees a payment; nobody can change, delete or wrongly reverse one', async () => {
    const id = randomUUID();
    await s.control`INSERT INTO clinic_payments (id, clinic_id, amount_paise, paid_on, method)
      VALUES (${id}, ${w.a.clinicId}, 100, '2026-12-01', 'cash')`;
    const owner = { userId: w.a.ownerId, clinicId: w.a.clinicId };
    const boss = { userId: w.superAdminId, clinicId: null };
    const insert = `INSERT INTO clinic_payments (clinic_id, amount_paise, paid_on, method, created_by)
      VALUES ($1, 100, '2026-12-01', 'cash', app.current_user_id())`;
    await asRole(s.controlApp, owner, async (q) => {
      expect(await q`SELECT id FROM clinic_payments`).toHaveLength(0);
      expect((await attempt(q, insert, [w.a.clinicId])).code).toBe('42501');
    });
    await asRole(s.controlApp, boss, async (q) => {
      for (const text of [
        'UPDATE clinic_payments SET amount_paise = 1',
        'DELETE FROM clinic_payments',
      ]) {
        expect((await attempt(q, text)).code).toBe('42501');
      }
    });
    // A reversal matches one payment of the same clinic, in full, once.
    const reverse = (clinicId: string, paise: number, target: string) =>
      s.control`INSERT INTO clinic_payments
        (clinic_id, amount_paise, paid_on, method, note, reverses_id)
        VALUES (${clinicId}, ${paise}, '2026-12-01', 'cash', 'Test', ${target}) RETURNING id`;
    await expect(reverse(w.b.clinicId, 100, id)).rejects.toMatchObject({ code: '23514' });
    await expect(reverse(w.a.clinicId, 99, id)).rejects.toMatchObject({ code: '23514' });
    const [done] = await reverse(w.a.clinicId, 100, id);
    await expect(reverse(w.a.clinicId, 100, id)).rejects.toMatchObject({ code: '23505' });
    await expect(reverse(w.a.clinicId, 100, String(done?.id))).rejects.toMatchObject({
      code: '23514',
    });
  });

  it('clinic_app has no privilege on the mirror and sync tables', async () => {
    // Only new or added clinics get these rows, and which test file ran first must not decide the
    // result.
    await s.control`INSERT INTO clinics_to_open (clinic_id, added_by, opened_at)
      VALUES (${w.a.clinicId}, ${w.a.ownerId}, now()) ON CONFLICT DO NOTHING`;
    await s.control`INSERT INTO clinics_to_pay (clinic_id, agreed_at, opened_at)
      VALUES (${w.a.clinicId}, now(), now()) ON CONFLICT DO NOTHING`;
    for (const [owner, app, tables] of [
      [s.patient, s.patientApp, NO_APP_ACCESS.patient],
      [s.control, s.controlApp, NO_APP_ACCESS.control],
    ] as const) {
      for (const t of tables) {
        const r = await asRole(app, { userId: w.a.ownerId, clinicId: w.a.clinicId }, (q) =>
          attempt(q, `SELECT count(*) FROM public.${t}`),
        );
        expect(r.code, t).toBe('42501');
        const [{ n } = { n: 0 }] = await owner.unsafe(`SELECT count(*)::int AS n FROM public.${t}`);
        expect(n, t).toBeGreaterThan(0);
      }
    }
  });
});

suite(
  'control',
  CONTROL_TABLES,
  () => w,
  () => s.control,
  () => s.controlApp,
);
suite(
  'shared patient DB',
  PATIENT_TABLES,
  () => worlds.patient,
  () => s.patient,
  () => s.patientApp,
);
suite(
  'BYO patient DB',
  PATIENT_TABLES,
  () => worlds.byo,
  () => s.byo,
  () => s.byoApp,
);

describe('clinics table', () => {
  it('A sees only its own clinic; cannot create, update or delete clinics it does not own', async () => {
    const res = await asRole(
      s.controlApp,
      { userId: w.a.ownerId, clinicId: w.a.clinicId },
      async (q) => ({
        readB: await q`SELECT count(*)::int AS n FROM clinics WHERE id = ${w.b.clinicId}`,
        readA: await q`SELECT count(*)::int AS n FROM clinics WHERE id = ${w.a.clinicId}`,
        insert: await attempt(
          q,
          `INSERT INTO clinics (name, slug, data_region) VALUES ('Test X', 'test-x-intruder', 'ap-mumbai-1')`,
        ),
        updateB: await attempt(q, `UPDATE clinics SET name = 'Hijacked' WHERE id = $1`, [
          w.b.clinicId,
        ]),
        deleteB: await attempt(q, `DELETE FROM clinics WHERE id = $1`, [w.b.clinicId]),
      }),
    );
    expect(res.readB[0]?.n).toBe(0);
    expect(res.readA[0]?.n).toBe(1);
    expect(res.insert.code).toBe('42501');
    expect(deniedOrNoop(res.updateB)).toBe(true);
    expect(deniedOrNoop(res.deleteB)).toBe(true);
    const [b] = await s.control`SELECT name FROM clinics WHERE id = ${w.b.clinicId}`;
    expect(b?.name).toBe('Test Clinic B');
  });

  it('cannot change data_region to a non-India region even as owner', async () => {
    const r = await asRole(s.controlApp, { userId: w.a.ownerId, clinicId: w.a.clinicId }, (q) =>
      attempt(q, `UPDATE clinics SET data_region = 'us-east-1' WHERE id = $1`, [w.a.clinicId]),
    );
    expect(r.ok).toBe(false); // no column grant on data_region; the CHECK would also refuse it
  });
});

describe('users across clinics', () => {
  it('A sees its own staff but not Clinic B staff, and sees no auth tables at all', async () => {
    const res = await asRole(
      s.controlApp,
      { userId: w.a.ownerId, clinicId: w.a.clinicId },
      async (q) => ({
        own: await q`SELECT count(*)::int AS n FROM users WHERE id IN (${w.a.ownerId}, ${w.a.doctorId})`,
        other:
          await q`SELECT count(*)::int AS n FROM users WHERE id IN (${w.b.ownerId}, ${w.b.doctorId})`,
        sessions: await attempt(q, 'SELECT * FROM sessions'),
        accounts: await attempt(q, 'SELECT * FROM accounts'),
        updateB: await attempt(q, `UPDATE users SET full_name = 'Hijacked' WHERE id = $1`, [
          w.b.ownerId,
        ]),
      }),
    );
    expect(res.own[0]?.n).toBe(2);
    expect(res.other[0]?.n).toBe(0);
    expect(res.sessions.code).toBe('42501');
    expect(res.accounts.code).toBe('42501');
    expect(deniedOrNoop(res.updateB)).toBe(true);
  });
});
