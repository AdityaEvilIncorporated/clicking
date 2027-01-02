import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { DB_ROLES } from '../src/roles';
import { MIGRATOR, PATIENT_APP_URL } from './env';
import { asRole, attempt, buildWorld, openStack, refreshMirror, type World } from './world';

const s = openStack();
let w: World;
let ownerRole: string;

beforeAll(async () => {
  w = await buildWorld(s);
  const [r] = await s.patient<{ u: string }[]>`SELECT current_user AS u`;
  ownerRole = r?.u ?? '';
});

afterAll(async () => {
  await s.end();
});

const asOwnerA = () => ({ userId: w.a.ownerId, clinicId: w.a.clinicId });

type RoleRow = {
  rolname: string;
  rolsuper: boolean;
  rolbypassrls: boolean;
  rolcreaterole: boolean;
  member_of: number;
};
const roleRows = (conn: postgres.Sql, names: string[]) => conn<RoleRow[]>`
  SELECT r.rolname, r.rolsuper, r.rolbypassrls, r.rolcreaterole,
         (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS member_of
  FROM pg_roles r WHERE r.rolname IN ${conn(names)} ORDER BY r.rolname`;

describe('role attributes (both servers)', () => {
  it('control: clinic_app, clinic_auth, clinic_sync, clinic_security are not superuser, NOBYPASSRLS, member of no role', async () => {
    const roles = await roleRows(s.control, [
      DB_ROLES.app,
      DB_ROLES.auth,
      DB_ROLES.sync,
      DB_ROLES.security,
    ]);
    expect(roles).toHaveLength(4);
    for (const r of roles) {
      expect(r, r.rolname).toMatchObject({
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        member_of: 0,
      });
    }
  });

  it('patient: clinic_app, clinic_outbox, clinic_storage_sweeper, clinic_security likewise', async () => {
    const roles = await roleRows(s.patient, [
      DB_ROLES.app,
      DB_ROLES.outbox,
      DB_ROLES.storageSweeper,
      DB_ROLES.security,
    ]);
    expect(roles).toHaveLength(4);
    for (const r of roles) {
      expect(r, r.rolname).toMatchObject({
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        member_of: 0,
      });
    }
  });

  it('no role on either server has BYPASSRLS except a superuser or the D-030 backup_reader', async () => {
    for (const conn of [s.control, s.patient]) {
      const rows = await conn<{ rolname: string }[]>`
        SELECT rolname FROM pg_roles WHERE rolbypassrls AND NOT rolsuper AND rolname <> 'backup_reader'`;
      expect(rows.map((r) => r.rolname)).toEqual([]);
    }
  });

  it('migrations, seed and the test world ran as a NON-superuser owner without BYPASSRLS (managed Postgres)', async () => {
    for (const conn of [s.control, s.patient, s.byo]) {
      const [me] = await conn<{ u: string; su: boolean; bypass: boolean }[]>`
        SELECT current_user AS u, rolsuper AS su, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user`;
      expect(me).toEqual({ u: MIGRATOR, su: false, bypass: false });
    }
    const [owned] = await s.patient<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
      WHERE c.relname = 'patients' AND r.rolname = ${MIGRATOR}`;
    expect(owned?.n).toBe(1);
  });

  it('clinic_app owns no table and is connected as itself (both DBs)', async () => {
    for (const [owner, app] of [
      [s.control, s.controlApp],
      [s.patient, s.patientApp],
    ] as const) {
      const [me] = await app<{ u: string }[]>`SELECT current_user AS u`;
      expect(me?.u).toBe(DB_ROLES.app);
      const owned = await owner`
        SELECT c.relname FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
        WHERE r.rolname IN ('clinic_app', 'clinic_auth', 'clinic_sync', 'clinic_outbox') AND c.relkind IN ('r', 'p', 'v', 'm')`;
      expect(owned).toHaveLength(0);
    }
  });
});

describe('clinic_app cannot bypass RLS', () => {
  const escapes: [string, string][] = [
    ['disable RLS', 'ALTER TABLE patients DISABLE ROW LEVEL SECURITY'],
    ['un-force RLS', 'ALTER TABLE patients NO FORCE ROW LEVEL SECURITY'],
    ['drop a policy', 'DROP POLICY clinic_isolation ON patients'],
    [
      'add a permissive policy',
      'CREATE POLICY open ON patients FOR ALL TO clinic_app USING (true)',
    ],
    ['SET ROLE to the owner', 'SET ROLE __OWNER__'],
    ['SET ROLE to clinic_security', 'SET ROLE clinic_security'],
    ['SET ROLE to clinic_outbox', 'SET ROLE clinic_outbox'],
    ['SET SESSION AUTHORIZATION', 'SET SESSION AUTHORIZATION __OWNER__'],
    ['grant itself a role', 'GRANT clinic_security TO clinic_app'],
    ['create a table in public', 'CREATE TABLE public.escape_hatch (id int)'],
    [
      'create a function in app',
      'CREATE FUNCTION app.escape() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$',
    ],
    [
      'replace a definer helper',
      'CREATE OR REPLACE FUNCTION app.current_clinic_id() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$',
    ],
    ['call the dock RLS installer', "SELECT app.enable_dock_rls('public.patients', 'x')"],
    [
      'write the membership mirror',
      `INSERT INTO clinic_members_cache (clinic_id, user_id, role) VALUES (app.setting_uuid('app.clinic_id'), gen_random_uuid(), 'owner')`,
    ],
    [
      'write the dock mirror',
      `INSERT INTO clinic_docks_cache (clinic_id, dock_id) VALUES (app.setting_uuid('app.clinic_id'), 'billing')`,
    ],
    ['read the mirror key', 'SELECT key FROM app.mirror_key'],
    ['install a mirror key', `SELECT app.install_mirror_key('\\x00'::bytea)`],
    ['drop the audit trigger', 'ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_append_only'],
    ['truncate a clinical table', 'TRUNCATE patients'],
  ];

  for (const [name, stmt] of escapes) {
    it(`cannot ${name} (patient DB)`, async () => {
      const r = await asRole(s.patientApp, asOwnerA(), (q) =>
        attempt(q, stmt.replaceAll('__OWNER__', ownerRole)),
      );
      expect(r.ok, r.message).toBe(false);
      expect(r.code).toMatch(/^42/); // 42501 insufficient_privilege (or 42xxx for missing objects it can't see)
    });
  }

  const controlEscapes: [string, string][] = [
    ['SET ROLE to clinic_auth', 'SET ROLE clinic_auth'],
    ['SET ROLE to clinic_security (control)', 'SET ROLE clinic_security'],
    ['disable RLS on memberships', 'ALTER TABLE clinic_memberships DISABLE ROW LEVEL SECURITY'],
    [
      'make itself super admin',
      `UPDATE users SET is_super_admin = true WHERE id = app.current_user_id()`,
    ],
    ['read encrypted patient DB URLs', 'SELECT patient_db_url_enc FROM clinics'],
    [
      'move a clinic to another patient DB',
      `UPDATE clinics SET patient_db_url_enc = NULL WHERE id = app.setting_uuid('app.clinic_id')`,
    ],
    [
      'set a patient DB without super admin',
      `SELECT app.set_clinic_patient_db(app.setting_uuid('app.clinic_id'), NULL, NULL)`,
    ],
    ['snapshot any clinic', `SELECT app.mirror_snapshot(app.setting_uuid('app.clinic_id'))`],
    ['bump the sync queue', `UPDATE clinic_sync_state SET version = version + 1`],
    ['SET ROLE to clinic_sync', 'SET ROLE clinic_sync'],
  ];
  for (const [name, stmt] of controlEscapes) {
    it(`cannot ${name} (control plane)`, async () => {
      const r = await asRole(s.controlApp, asOwnerA(), (q) => attempt(q, stmt));
      expect(r.ok, r.message).toBe(false);
      expect(r.code).toMatch(/^42/);
    });
  }

  it('row_security = off makes queries fail instead of bypassing policies', async () => {
    const r = await asRole(s.patientApp, asOwnerA(), async (q) => {
      await q`SET LOCAL row_security = off`;
      return attempt(q, 'SELECT count(*) FROM patients');
    });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('42501');
  });
});

describe('missing or forged request context denies (never errors open)', () => {
  const countPatients = (ctx: { userId?: string | null; clinicId?: string | null }) =>
    asRole(
      s.patientApp,
      ctx,
      async (q) => (await q`SELECT count(*)::int AS n FROM patients`)[0]?.n,
    );

  it('no settings at all → 0 rows', async () => {
    expect(await countPatients({})).toBe(0);
  });
  it('empty settings → 0 rows', async () => {
    expect(await countPatients({ userId: null, clinicId: null })).toBe(0);
  });
  it('malformed settings → 0 rows, not a cast error', async () => {
    expect(
      await countPatients({ userId: 'not-a-uuid', clinicId: "'; DROP TABLE patients; --" }),
    ).toBe(0);
  });
  it('clinic set but no user → 0 rows', async () => {
    expect(await countPatients({ clinicId: w.a.clinicId })).toBe(0);
  });
  it('user set to a clinic they are not a member of → 0 rows', async () => {
    expect(await countPatients({ userId: w.a.ownerId, clinicId: w.b.clinicId })).toBe(0);
    expect(await countPatients({ userId: w.outsiderId, clinicId: w.b.clinicId })).toBe(0);
  });
  it('super admin gets no clinical data without a membership', async () => {
    expect(await countPatients({ userId: w.superAdminId, clinicId: w.a.clinicId })).toBe(0);
  });
  it('an inactive membership grants nothing', async () => {
    await s.control`UPDATE clinic_memberships SET active = false WHERE clinic_id = ${w.a.clinicId} AND user_id = ${w.a.doctorId}`;
    try {
      await refreshMirror(s, w.a.clinicId);
      expect(await countPatients({ userId: w.a.doctorId, clinicId: w.a.clinicId })).toBe(0);
    } finally {
      await s.control`UPDATE clinic_memberships SET active = true WHERE clinic_id = ${w.a.clinicId} AND user_id = ${w.a.doctorId}`;
      await refreshMirror(s, w.a.clinicId);
    }
    expect(await countPatients({ userId: w.a.doctorId, clinicId: w.a.clinicId })).toBe(1);
  });
  it('settings do not outlive the transaction (SET LOCAL)', async () => {
    const single = postgres(PATIENT_APP_URL, { max: 1, onnotice: () => undefined });
    try {
      await asRole(single, asOwnerA(), (q) => q`SELECT 1`);
      const [after] = await single`SELECT count(*)::int AS n FROM patients`;
      expect(after?.n).toBe(0);
    } finally {
      await single.end();
    }
  });
});

describe('audit_logs is append-only', () => {
  it('clinic_app can insert its own clinic entries but cannot update or delete', async () => {
    const res = await asRole(s.patientApp, asOwnerA(), async (q) => ({
      insert: await attempt(
        q,
        `INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type) VALUES ($1, $2, 'rx.viewed', 'prescription')`,
        [w.a.clinicId, w.a.ownerId],
      ),
      spoofActor: await attempt(
        q,
        `INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type) VALUES ($1, $2, 'rx.viewed', 'prescription')`,
        [w.a.clinicId, w.a.doctorId],
      ),
      update: await attempt(q, `UPDATE audit_logs SET action = 'x.y' WHERE clinic_id = $1`, [
        w.a.clinicId,
      ]),
      del: await attempt(q, `DELETE FROM audit_logs WHERE clinic_id = $1`, [w.a.clinicId]),
    }));
    expect(res.insert.ok).toBe(true);
    expect(res.spoofActor.code).toBe('42501');
    expect(res.update.code).toBe('42501');
    expect(res.del.code).toBe('42501');
  });

  it('the trigger rejects UPDATE, DELETE and TRUNCATE even for the table owner', async () => {
    for (const stmt of [
      `UPDATE audit_logs SET action = 'x.y' WHERE clinic_id = '${w.a.clinicId}'`,
      `DELETE FROM audit_logs WHERE clinic_id = '${w.a.clinicId}'`,
      'TRUNCATE audit_logs',
    ]) {
      await expect(s.patient.unsafe(stmt), stmt).rejects.toThrow(/append-only/);
    }
    const [n] =
      await s.patient`SELECT count(*)::int AS n FROM audit_logs WHERE clinic_id = ${w.a.clinicId}`;
    expect(n?.n).toBeGreaterThan(0);
  });

  it('consents are append-only too (withdrawal is a new row)', async () => {
    await expect(
      s.patient`UPDATE consents SET granted = false WHERE clinic_id = ${w.a.clinicId}`,
    ).rejects.toThrow(/append-only/);
    await expect(s.patient`DELETE FROM consents WHERE clinic_id = ${w.a.clinicId}`).rejects.toThrow(
      /append-only/,
    );
  });
});

describe('approved prescriptions are immutable', () => {
  it('a draft can be edited; an approved version cannot be edited or deleted', async () => {
    const res = await asRole(
      s.patientApp,
      { userId: w.a.doctorId, clinicId: w.a.clinicId },
      async (q) => ({
        draft: await attempt(
          q,
          `UPDATE prescriptions SET structured_rx = '{"medications":[]}' WHERE id = $1`,
          [w.a.prescriptionId],
        ),
        approved: await attempt(q, `UPDATE prescriptions SET structured_rx = '{}' WHERE id = $1`, [
          w.a.approvedPrescriptionId,
        ]),
        del: await attempt(q, `DELETE FROM prescriptions WHERE id = $1`, [w.a.prescriptionId]),
      }),
    );
    expect(res.draft).toMatchObject({ ok: true, count: 1 });
    expect(res.approved.ok).toBe(false);
    expect(res.approved.message).toMatch(/immutable/);
    expect(res.del.code).toBe('42501'); // no DELETE grant at all
  });
});

describe('approval needs every required medicine field (D-007, null-dose block)', () => {
  const drug = (over: Record<string, unknown>) => ({
    brand: 'Testbrand 500',
    generic_salt: 'Testamol 500 mg',
    dose: '1 tablet',
    frequency: 'BD',
    duration: { value: 5, unit: 'days' },
    route: null,
    instructions: null,
    source_quote: null,
    confidence: null,
    ...over,
  });
  const approve = (rx: unknown, version: number) =>
    asRole(s.patientApp, { userId: w.a.doctorId, clinicId: w.a.clinicId }, (q) =>
      attempt(
        q,
        `INSERT INTO prescriptions (clinic_id, encounter_id, version, status, structured_rx, approved_at, approved_by)
         VALUES ($1, $2, $3, 'approved', $4::jsonb, now(), $5)`,
        [w.a.clinicId, w.a.encounterId, version, rx, w.a.doctorId],
      ),
    );

  for (const [field, value] of [
    ['dose', null],
    ['dose', '  '],
    ['generic_salt', '  '],
    ['brand', '  '],
    ['frequency', null],
    ['duration', null],
  ] as const) {
    it(`refuses an approved Rx whose ${field} is ${JSON.stringify(value)}`, async () => {
      const r = await approve({ medications: [drug({}), drug({ [field]: value })] }, 50);
      expect(r.ok).toBe(false);
      expect(r.message).toContain('prescriptions_approved_rx_complete');
    });
  }

  it('refuses a medicine with neither a brand nor a salt, and accepts one without a salt', async () => {
    const nameless = await approve(
      { medications: [drug({ brand: null, generic_salt: null })] },
      50,
    );
    expect(nameless.message).toContain('prescriptions_approved_rx_complete');
    const typed = await approve({ medications: [drug({ generic_salt: null })] }, 54);
    expect(typed.ok, typed.message).toBe(true);
  });

  it('accepts a complete Rx and an advice-only Rx', async () => {
    const full = await approve({ medications: [drug({})] }, 51);
    expect(full.ok, full.message).toBe(true);
    expect((await approve({ medications: [] }, 52)).ok).toBe(true);
  });

  it('accepts a missing dose only when that check was off, and never a nameless medicine', async () => {
    const approveOff = (rx: unknown, version: number, off: string[]) =>
      asRole(s.patientApp, { userId: w.a.doctorId, clinicId: w.a.clinicId }, (q) =>
        attempt(
          q,
          `INSERT INTO prescriptions (clinic_id, encounter_id, version, status, structured_rx, approved_at, approved_by, checks_off)
           VALUES ($1, $2, $3, 'approved', $4::jsonb, now(), $5, $6::text[])`,
          [w.a.clinicId, w.a.encounterId, version, rx, w.a.doctorId, off],
        ),
      );
    const missing = { medications: [drug({ dose: null, duration: null })] };
    expect((await approveOff(missing, 55, ['allergy'])).message).toContain(
      'prescriptions_approved_rx_complete',
    );
    const ok = await approveOff(missing, 55, ['missing_dose']);
    expect(ok.ok, ok.message).toBe(true);
    for (const bad of [drug({ dose: ' ' }), drug({ brand: null, generic_salt: null })]) {
      const r = await approveOff({ medications: [bad] }, 56, ['missing_dose']);
      expect(r.message).toContain('prescriptions_approved_rx_complete');
    }
    const consent = await approveOff({ medications: [drug({})] }, 56, ['consent']);
    expect(consent.message).toContain('prescriptions_checks_off_valid');
  });

  it('a draft may still hold nulls', async () => {
    const r = await asRole(s.patientApp, { userId: w.a.doctorId, clinicId: w.a.clinicId }, (q) =>
      attempt(
        q,
        `INSERT INTO prescriptions (clinic_id, encounter_id, version, status, structured_rx) VALUES ($1, $2, 53, 'draft', $3::jsonb)`,
        [w.a.clinicId, w.a.encounterId, { medications: [drug({ dose: null })] }],
      ),
    );
    expect(r.ok).toBe(true);
  });

  it('a draft with a null dose cannot be flipped to approved', async () => {
    const r = await asRole(s.patientApp, { userId: w.a.doctorId, clinicId: w.a.clinicId }, (q) =>
      attempt(
        q,
        `UPDATE prescriptions SET status = 'approved', approved_at = now(), approved_by = $2 WHERE encounter_id = $1 AND version = 53`,
        [w.a.encounterId, w.a.doctorId],
      ),
    );
    expect(r.message).toContain('prescriptions_approved_rx_complete');
  });
});

describe('roles inside a clinic', () => {
  it('only the clinic owner manages memberships', async () => {
    const r = await asRole(s.controlApp, { userId: w.a.doctorId, clinicId: w.a.clinicId }, (q) =>
      attempt(
        q,
        `UPDATE clinic_memberships SET role = 'owner', doctor_profile = NULL WHERE user_id = $1`,
        [w.a.doctorId],
      ),
    );
    expect(r).toMatchObject({ ok: true, count: 0 });
  });
});

describe('clinic_auth (Better Auth) role', () => {
  it('manages auth tables but cannot read clinic data or grant super admin', async () => {
    const res = await asRole(s.auth, {}, async (q) => ({
      users: await attempt(q, 'SELECT id FROM users LIMIT 1'),
      session: await attempt(
        q,
        `INSERT INTO sessions (user_id, token, expires_at) VALUES ($1, $2, now() + interval '1 day')`,
        [w.a.ownerId, `test-token-${w.a.ownerId}`],
      ),
      patients: await attempt(q, 'SELECT * FROM patients'),
      clinics: await attempt(q, 'SELECT * FROM clinics'),
      superAdmin: await attempt(q, 'UPDATE users SET is_super_admin = true WHERE id = $1', [
        w.a.ownerId,
      ]),
      insertAdmin: await attempt(
        q,
        `INSERT INTO users (email, full_name, is_super_admin) VALUES ('evil@example.test', 'Test Evil', true)`,
      ),
    }));
    expect(res.users.ok).toBe(true);
    expect(res.session.ok).toBe(true);
    expect(res.patients.code).toBe('42P01'); // no PHI table exists in the control plane at all
    expect(res.clinics.code).toBe('42501');
    expect(res.superAdmin.code).toBe('42501');
    expect(res.insertAdmin.code).toBe('42501');
  });
});
