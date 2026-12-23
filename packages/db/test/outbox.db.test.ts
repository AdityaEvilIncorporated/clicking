import { randomUUID } from 'node:crypto';
import { EventTypeSchema } from '@clinic-os/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asRole, buildWorld, openStack, type World } from './world';

/*
 * clinic_outbox (migration 0006): the event_outbox dispatcher's own narrow role. It must be able
 * to claim and mark undelivered events, and nothing else: no other table, no INSERT/DELETE, no
 * rewriting of payloads, no BYPASSRLS, no SET ROLE escape.
 */

// The outbox lives in the patient DB (D-024).
const s = openStack();
const owner = s.patient;
const app = s.patientApp;
const outbox = s.outbox;
let w: World;

interface Attempt {
  ok: boolean;
  count: number;
  code?: string;
}
async function tryAs(text: string, params: unknown[] = []): Promise<Attempt> {
  try {
    const res = await outbox.begin((q) => q.unsafe(text, params as never[]));
    return { ok: true, count: (res as unknown as { count: number }).count };
  } catch (err) {
    return { ok: false, count: 0, code: (err as { code?: string }).code ?? 'unknown' };
  }
}

async function newEvent(clinicId: string): Promise<string> {
  const id = randomUUID();
  await owner`INSERT INTO event_outbox (id, clinic_id, type, idempotency_key, payload)
              VALUES (${id}, ${clinicId}, 'encounter.created', ${`ob-${id}`}, ${owner.json({ encounter_id: id })})`;
  return id;
}

beforeAll(async () => {
  w = await buildWorld(s);
});

afterAll(async () => {
  await s.end();
});

describe('clinic_outbox role', () => {
  it('is not superuser, not BYPASSRLS, member of no role, owns nothing', async () => {
    const [r] = await owner`
      SELECT r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb,
             (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS member_of,
             (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid) AS owned
        FROM pg_roles r WHERE r.rolname = 'clinic_outbox'`;
    expect(r).toEqual({
      rolsuper: false,
      rolbypassrls: false,
      rolcreaterole: false,
      rolcreatedb: false,
      member_of: 0,
      owned: 0,
    });
  });

  it('has table privileges on event_outbox only', async () => {
    const rows = await owner`
      SELECT DISTINCT table_name FROM information_schema.column_privileges
       WHERE grantee = 'clinic_outbox'
      UNION
      SELECT DISTINCT table_name FROM information_schema.table_privileges
       WHERE grantee = 'clinic_outbox'`;
    expect(rows.map((x) => x.table_name)).toEqual(['event_outbox']);
  });

  it('cannot read clinical, auth or entitlement tables', async () => {
    // users/sessions/entitlements are in the control plane (D-024): here the mirrors stand in.
    for (const t of [
      'patients',
      'encounters',
      'prescriptions',
      'consents',
      'audit_logs',
      'clinic_members_cache',
      'clinic_docks_cache',
      'clinic_mirror',
    ]) {
      const r = await tryAs(`SELECT 1 FROM public.${t} LIMIT 1`);
      expect(r.code, t).toBe('42501');
    }
  });

  it('cannot insert, delete or truncate events, or rewrite their content', async () => {
    const id = await newEvent(w.a.clinicId);
    expect(
      (
        await tryAs(
          `INSERT INTO event_outbox (clinic_id, type, idempotency_key, payload) VALUES ($1, 'encounter.created', 'forged-event', '{}')`,
          [w.a.clinicId],
        )
      ).code,
    ).toBe('42501');
    expect((await tryAs('DELETE FROM event_outbox WHERE id = $1', [id])).code).toBe('42501');
    expect((await tryAs('TRUNCATE event_outbox')).code).toBe('42501');
    for (const set of [
      `payload = '{}'::jsonb`,
      `type = 'rx.approved'`,
      `clinic_id = '${w.b.clinicId}'`,
      `idempotency_key = 'changed-key'`,
    ]) {
      expect((await tryAs(`UPDATE event_outbox SET ${set} WHERE id = $1`, [id])).code, set).toBe(
        '42501',
      );
    }
  });

  it('cannot escape via SET ROLE or by calling has_dock()', async () => {
    for (const stmt of [
      'SET ROLE clinic_app',
      'SET ROLE clinic_security',
      'ALTER TABLE event_outbox DISABLE ROW LEVEL SECURITY',
    ]) {
      expect((await tryAs(stmt)).ok, stmt).toBe(false);
    }
    expect((await tryAs(`SELECT app.has_dock($1, 'reception-queue')`, [w.a.clinicId])).code).toBe(
      '42501',
    );
    expect(
      (await tryAs(`SELECT app.dock_enabled($1, 'reception-queue')`, [w.a.clinicId])).code,
    ).toBe('42501');
  });

  it('claims due events with FOR UPDATE SKIP LOCKED and marks them published', async () => {
    const id = await newEvent(w.a.clinicId);
    const done = await outbox.begin(async (q) => {
      const rows = await q`SELECT id, payload FROM event_outbox
                            WHERE id = ${id} AND published_at IS NULL AND next_attempt_at <= now()
                            FOR UPDATE SKIP LOCKED`;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.payload).toEqual({ encounter_id: id });
      return q`UPDATE event_outbox SET published_at = now(), attempts = attempts + 1 WHERE id = ${id}`;
    });
    expect(done.count).toBe(1);
    const [row] =
      await owner`SELECT published_at IS NOT NULL AS pub FROM event_outbox WHERE id = ${id}`;
    expect(row?.pub).toBe(true);
  });

  it('cannot re-queue or touch an already published event', async () => {
    const id = await newEvent(w.a.clinicId);
    await owner`UPDATE event_outbox SET published_at = now() WHERE id = ${id}`;
    for (const set of ['published_at = NULL', 'attempts = 0', 'next_attempt_at = now()']) {
      expect((await tryAs(`UPDATE event_outbox SET ${set} WHERE id = $1`, [id])).count, set).toBe(
        0,
      );
    }
    const [row] =
      await owner`SELECT published_at IS NOT NULL AS pub FROM event_outbox WHERE id = ${id}`;
    expect(row?.pub).toBe(true);
  });

  it('cannot read last_error (column not granted)', async () => {
    expect((await tryAs('SELECT last_error FROM event_outbox LIMIT 1')).code).toBe('42501');
  });
});

describe('app.outbox_has_dock()', () => {
  it('answers for any clinic (from the mirrored entitlements), but only to clinic_outbox', async () => {
    const [a] = await outbox`SELECT app.outbox_has_dock(${w.a.clinicId}, 'reception-queue') AS on,
                                    app.outbox_has_dock(${w.b.clinicId}, 'billing') AS off,
                                    app.outbox_has_dock(${w.b.clinicId}, 'tv-board') AS override`;
    expect(a).toEqual({ on: true, off: false, override: true });
    const res = await asRole(app, { userId: w.a.ownerId, clinicId: w.a.clinicId }, (q) =>
      q
        .savepoint((sp) => sp`SELECT app.outbox_has_dock(${w.b.clinicId}, 'reception-queue')`)
        .then(
          () => 'ok',
          (e: { code?: string }) => e.code,
        ),
    );
    expect(res).toBe('42501');
  });
});

describe('event_outbox.type', () => {
  it('accepts every event type in the contract and nothing else', async () => {
    const insert = (type: string) =>
      owner`INSERT INTO event_outbox (clinic_id, type, idempotency_key, payload)
            VALUES (${w.a.clinicId}, ${type}, ${`type-${randomUUID()}`}, '{}'::jsonb)`.then(
        () => 'ok',
        (e: { code?: string }) => e.code,
      );
    for (const type of EventTypeSchema.options) expect(await insert(type), type).toBe('ok');
    expect(await insert('lab.deleted')).toBe('23514');
  });
});
