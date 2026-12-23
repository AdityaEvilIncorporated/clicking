import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  asRole,
  buildWorld,
  makeClinic,
  openStack,
  refreshMirror,
  type ClinicWorld,
  type Q,
} from './world';

/*
 * Control 0013 (T-082): role changes, removal and the last-owner rule, as clinic_app.
 */
const s = openStack();
let a: ClinicWorld;
let b: ClinicWorld;
let coOwnerId: string;
const profile = {
  registration_number: 'TEST-1',
  council: 'Test Medical Council',
  qualifications: ['MBBS'],
  specialty: null,
  signature_url: null,
};

const as = <T>(userId: string, clinicId: string, fn: (q: Q) => Promise<T>) =>
  asRole(s.controlApp, { userId, clinicId }, fn);

async function memberId(clinicId: string, userId: string): Promise<string> {
  const [m] = await s.control<{ id: string }[]>`
    SELECT id FROM clinic_memberships WHERE clinic_id = ${clinicId} AND user_id = ${userId}`;
  if (!m) throw new Error('no membership');
  return m.id;
}

const member = async (clinicId: string, userId: string) =>
  (
    await s.control<{ role: string; active: boolean }[]>`
      SELECT role, active FROM clinic_memberships
       WHERE clinic_id = ${clinicId} AND user_id = ${userId}`
  )[0];

const activeOwners = async (clinicId: string) =>
  (
    await s.control<{ n: number }[]>`
      SELECT count(*)::int AS n FROM clinic_memberships
       WHERE clinic_id = ${clinicId} AND role = 'owner' AND active`
  )[0]?.n;

const sessionCount = async (userId: string) =>
  (
    await s.control<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM sessions WHERE user_id = ${userId}`
  )[0]?.n;

const addSession = (userId: string) => s.control`
  INSERT INTO sessions (user_id, token, expires_at)
  VALUES (${userId}, ${randomUUID()}, now() + interval '1 day')`;

const remove = (q: Q, clinicId: string, id: string) =>
  q`SELECT * FROM app.remove_clinic_member(${clinicId}::uuid, ${id}::uuid)`;
const changeRole = (q: Q, clinicId: string, id: string, role: string) =>
  q`SELECT * FROM app.change_clinic_member_role(${clinicId}::uuid, ${id}::uuid, ${role})`;

/** Resolves once some control-DB transaction is waiting on a lock. */
async function waitForLock(): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const [r] = await s.control<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`;
    if (r && r.n > 0) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error('the second transaction never waited on a lock');
}

/**
 * Runs both as owners acting at the same time: `first` is done but not committed when `second`
 * starts, and commits only once `second` is waiting. Returns what happened to `second`.
 */
async function race(
  first: { userId: string; run: (q: Q) => Promise<unknown> },
  second: { userId: string; run: (q: Q) => Promise<unknown> },
): Promise<{ hint?: string; code?: string } | 'committed'> {
  let secondDone: Promise<{ hint?: string; code?: string } | 'committed'> | undefined;
  await as(first.userId, a.clinicId, async (q) => {
    await first.run(q);
    secondDone = as(second.userId, a.clinicId, second.run).then(
      () => 'committed' as const,
      (err: { hint?: string; code?: string }) => err,
    );
    await waitForLock();
  });
  if (!secondDone) throw new Error('second transaction did not start');
  return secondDone;
}

beforeAll(async () => {
  ({ b } = await buildWorld(s));
});
beforeEach(async () => {
  a = await makeClinic(s, 'StaffA', 1);
  coOwnerId = randomUUID();
  await s.control`INSERT INTO users (id, email, full_name)
                  VALUES (${coOwnerId}, ${`co-${coOwnerId}@example.test`}, 'Test Co-owner')`;
  await s.control`INSERT INTO clinic_memberships (clinic_id, user_id, role)
                  VALUES (${a.clinicId}, ${coOwnerId}, 'owner')`;
});
afterAll(async () => {
  await s.end();
});

describe('last active owner', () => {
  const direct = {
    demoted: `UPDATE clinic_memberships SET role = 'nurse' WHERE clinic_id = $1 AND role = 'owner'`,
    deactivated: `UPDATE clinic_memberships SET active = false WHERE clinic_id = $1 AND role = 'owner'`,
    deleted: `DELETE FROM clinic_memberships WHERE clinic_id = $1 AND role = 'owner'`,
  };
  it.each(Object.entries(direct))(
    'all owners at once cannot be %s by a plain statement, even as the table owner',
    async (_name, statement) => {
      await expect(s.control.unsafe(statement, [a.clinicId])).rejects.toMatchObject({
        code: '23514',
        hint: 'last_owner',
      });
      expect(await activeOwners(a.clinicId)).toBe(2);
    },
  );

  it('one of two owners can step down, then the other cannot step down or leave', async () => {
    const own = await memberId(a.clinicId, a.ownerId);
    const co = await memberId(a.clinicId, coOwnerId);
    await as(coOwnerId, a.clinicId, (q) => changeRole(q, a.clinicId, co, 'nurse'));
    expect(await member(a.clinicId, coOwnerId)).toEqual({ role: 'nurse', active: true });
    for (const run of [
      (q: Q) => changeRole(q, a.clinicId, own, 'nurse'),
      (q: Q) => remove(q, a.clinicId, own),
    ]) {
      await expect(as(a.ownerId, a.clinicId, run)).rejects.toMatchObject({ hint: 'last_owner' });
    }
    expect(await activeOwners(a.clinicId)).toBe(1);
  });

  it('two owners stepping down at the same time: the second is refused', async () => {
    const own = await memberId(a.clinicId, a.ownerId);
    const co = await memberId(a.clinicId, coOwnerId);
    const second = await race(
      { userId: a.ownerId, run: (q) => changeRole(q, a.clinicId, own, 'nurse') },
      { userId: coOwnerId, run: (q) => changeRole(q, a.clinicId, co, 'nurse') },
    );
    expect(second).toMatchObject({ code: '23514', hint: 'last_owner' });
    expect(await activeOwners(a.clinicId)).toBe(1);
  });

  it('two plain updates at the same time: the trigger alone refuses the second', async () => {
    const demote = (userId: string) => (q: Q) =>
      q`UPDATE clinic_memberships SET role = 'nurse'
         WHERE clinic_id = ${a.clinicId} AND user_id = ${userId}`;
    const second = await race(
      { userId: a.ownerId, run: demote(a.ownerId) },
      { userId: coOwnerId, run: demote(coOwnerId) },
    );
    expect(second).toMatchObject({ code: '23514', hint: 'last_owner' });
    expect(await activeOwners(a.clinicId)).toBe(1);
  });

  it('two owners removing each other at the same time: the removed one is refused', async () => {
    const own = await memberId(a.clinicId, a.ownerId);
    const co = await memberId(a.clinicId, coOwnerId);
    const second = await race(
      { userId: a.ownerId, run: (q) => remove(q, a.clinicId, co) },
      { userId: coOwnerId, run: (q) => remove(q, a.clinicId, own) },
    );
    expect(second).toMatchObject({ code: '42501', hint: 'not_owner' });
    expect(await member(a.clinicId, a.ownerId)).toEqual({ role: 'owner', active: true });
    expect(await member(a.clinicId, coOwnerId)).toEqual({ role: 'owner', active: false });
  });
});

describe('who can act on whom', () => {
  it('a non-owner, and an owner of another clinic, are refused', async () => {
    const target = await memberId(a.clinicId, coOwnerId);
    for (const [userId, clinicId] of [
      [a.doctorId, a.clinicId],
      [b.ownerId, a.clinicId],
      [b.ownerId, b.clinicId],
    ] as const) {
      for (const run of [
        (q: Q) => remove(q, a.clinicId, target),
        (q: Q) => changeRole(q, a.clinicId, target, 'nurse'),
      ]) {
        await expect(as(userId, clinicId, run)).rejects.toMatchObject({ code: '42501' });
      }
    }
    expect(await member(a.clinicId, coOwnerId)).toEqual({ role: 'owner', active: true });
  });

  it('an owner naming their own clinic but another clinic’s member changes nothing', async () => {
    const target = await memberId(b.clinicId, b.doctorId);
    expect(await as(a.ownerId, a.clinicId, (q) => remove(q, a.clinicId, target))).toHaveLength(0);
    expect(
      await as(a.ownerId, a.clinicId, (q) => changeRole(q, a.clinicId, target, 'nurse')),
    ).toHaveLength(0);
    expect(await member(b.clinicId, b.doctorId)).toEqual({ role: 'doctor', active: true });
  });

  it('an owner with a co-owner cannot remove themselves', async () => {
    const own = await memberId(a.clinicId, a.ownerId);
    await expect(
      as(a.ownerId, a.clinicId, (q) => remove(q, a.clinicId, own)),
    ).rejects.toMatchObject({ hint: 'self_removal' });
    expect(await member(a.clinicId, a.ownerId)).toEqual({ role: 'owner', active: true });
  });

  it('clinic_auth cannot call the functions, and the lock helper is private', async () => {
    const [r] = await s.control`
      SELECT has_function_privilege('clinic_auth', 'app.remove_clinic_member(uuid, uuid)', 'EXECUTE') AS auth,
             has_function_privilege('clinic_app', 'app.lock_clinic_member(uuid, uuid)', 'EXECUTE') AS helper`;
    expect(r).toEqual({ auth: false, helper: false });
  });
});

describe('removal', () => {
  it('ends sessions, keeps the row, and the patient DB refuses them after the mirror refresh', async () => {
    await addSession(a.doctorId);
    const seen = () =>
      asRole(
        s.patientApp,
        { userId: a.doctorId, clinicId: a.clinicId },
        (q) => q`SELECT id FROM patients`,
      );
    expect(await seen()).toHaveLength(1);

    const target = await memberId(a.clinicId, a.doctorId);
    await as(a.ownerId, a.clinicId, (q) => remove(q, a.clinicId, target));
    expect(await member(a.clinicId, a.doctorId)).toEqual({ role: 'doctor', active: false });
    expect(await sessionCount(a.doctorId)).toBe(0);

    expect(await refreshMirror(s, a.clinicId)).toBe(true);
    expect(await seen()).toHaveLength(0);
  });

  it('keeps the sessions of someone who works at another clinic, and of a super admin', async () => {
    await s.control`INSERT INTO clinic_memberships (clinic_id, user_id, role)
                    VALUES (${b.clinicId}, ${a.doctorId}, 'nurse')`;
    await s.control`UPDATE users SET is_super_admin = true WHERE id = ${coOwnerId}`;
    for (const userId of [a.doctorId, coOwnerId]) {
      await addSession(userId);
      const target = await memberId(a.clinicId, userId);
      await as(a.ownerId, a.clinicId, (q) => remove(q, a.clinicId, target));
      expect(await sessionCount(userId)).toBe(1);
    }
    expect(await member(b.clinicId, a.doctorId)).toEqual({ role: 'nurse', active: true });
  });
});

it('a role change keeps the doctor-profile rule', async () => {
  const co = await memberId(a.clinicId, coOwnerId);
  await expect(
    as(a.ownerId, a.clinicId, (q) => changeRole(q, a.clinicId, co, 'doctor')),
  ).rejects.toMatchObject({ code: '23514' });
  await as(
    a.ownerId,
    a.clinicId,
    (q) => q`SELECT * FROM app.change_clinic_member_role(
      ${a.clinicId}::uuid, ${co}::uuid, 'doctor', ${q.json(profile)})`,
  );
  expect(await member(a.clinicId, coOwnerId)).toEqual({ role: 'doctor', active: true });
});
