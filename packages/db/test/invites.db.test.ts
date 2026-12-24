import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { asRole, makeClinic, openStack, type ClinicWorld, type Q } from './world';

/*
 * T-129: an invitation from the clinic's owner is the only way staff get into a clinic
 * (control 0008 and 0027), as clinic_app.
 */
const s = openStack();
let a: ClinicWorld;
let email: string;
beforeAll(async () => {
  a = await makeClinic(s, 'InviteA', 1);
});
beforeEach(() => {
  email = `guest-${randomUUID()}@example.test`;
});
afterAll(async () => {
  await s.end();
});

const as = <T>(userId: string, fn: (q: Q) => Promise<T>) =>
  asRole(s.controlApp, { userId, clinicId: a.clinicId }, fn);
const invite = (role: string, to = email, by = a.ownerId) =>
  as(
    by,
    (q) => q`SELECT outcome FROM app.invite_clinic_member(
      ${a.clinicId}::uuid, ${to}, 'Test Guest', ${role}, NULL)`,
  );
const withdraw = (q: Q) => q`
  UPDATE clinic_invites SET status = 'revoked'
   WHERE clinic_id = ${a.clinicId} AND email = ${email} AND status = 'pending' RETURNING id`;
const accept = async (userId: string) => {
  const [row] = await as(
    userId,
    (q) => q<{ n: number }[]>`SELECT app.accept_clinic_invites() AS n`,
  );
  return row?.n;
};
/** Someone who has just signed in with this address for the first time. */
async function signUp(address: string): Promise<string> {
  const id = randomUUID();
  await s.control`INSERT INTO users (id, email, full_name) VALUES (${id}, ${address}, 'Test Guest')`;
  return id;
}
const memberships = async (userId: string) => [
  ...(await s.control`
    SELECT clinic_id, role, active FROM clinic_memberships WHERE user_id = ${userId}`),
];
const inviteStatus = async () =>
  (await s.control`SELECT status FROM clinic_invites WHERE email = ${email}`).map(
    (r) => r.status as string,
  );

it.each(['receptionist', 'nurse', 'owner'])('gives exactly the invited role: %s', async (role) => {
  expect(await invite(role, ` ${email.toUpperCase()} `)).toEqual([{ outcome: 'invited' }]);
  const guest = await signUp(email);
  expect(await memberships(guest)).toEqual([]);
  expect(await accept(guest)).toBe(1);
  expect(await memberships(guest)).toEqual([{ clinic_id: a.clinicId, role, active: true }]);
  // Used once.
  expect(await accept(guest)).toBe(0);
});

it('names a new account as the invitation does, and never renames anyone else', async () => {
  const nameOf = async (id: string) =>
    (await s.control`SELECT full_name FROM users WHERE id = ${id}`)[0]?.full_name as string;
  const newUser = async () => {
    const id = await signUp(email);
    await s.control`UPDATE users SET full_name = 'New user' WHERE id = ${id}`;
    return id;
  };
  await invite('receptionist');
  const invitedFirst = await newUser();
  await accept(invitedFirst);
  expect(await nameOf(invitedFirst)).toBe('Test Guest');

  email = `guest-${randomUUID()}@example.test`;
  const signedInFirst = await newUser();
  await invite('receptionist');
  expect(await nameOf(signedInFirst)).toBe('Test Guest');

  await s.control`UPDATE users SET full_name = 'Test Own Name' WHERE id = ${signedInFirst}`;
  await invite('nurse');
  expect(await nameOf(signedInFirst)).toBe('Test Own Name');
});

it('works for the invited address only', async () => {
  await invite('receptionist');
  for (const address of [`x${email}`, email.replace('@', '+desk@'), `${email}.in`]) {
    const other = await signUp(address);
    expect(await accept(other)).toBe(0);
    expect(await memberships(other)).toEqual([]);
  }
  expect(await inviteStatus()).toEqual(['pending']);
});

it('a withdrawn invitation gives nothing', async () => {
  await invite('receptionist');
  expect(await as(a.ownerId, withdraw)).toHaveLength(1);
  const guest = await signUp(email);
  expect(await accept(guest)).toBe(0);
  expect(await memberships(guest)).toEqual([]);
});

it('an invitation being withdrawn at the same moment gives nothing', async () => {
  await invite('receptionist');
  const guest = await signUp(email);
  let accepting: Promise<number | undefined> | undefined;
  await as(a.ownerId, async (q) => {
    await withdraw(q);
    accepting = accept(guest);
    // Commit only once the other side is waiting.
    for (let i = 0; i < 200; i++) {
      const [lock] = await s.control`SELECT 1 FROM pg_locks WHERE NOT granted LIMIT 1`;
      if (lock) return;
      await new Promise((done) => setTimeout(done, 10));
    }
    throw new Error('accepting never waited for the withdrawal');
  });
  expect(await accepting).toBe(0);
  expect(await memberships(guest)).toEqual([]);
  expect(await inviteStatus()).toEqual(['revoked']);
});

it('someone who was removed does not come back through an old invitation', async () => {
  await invite('receptionist');
  const guest = await signUp(email);
  await accept(guest);
  await as(
    a.ownerId,
    (q) => q`SELECT app.remove_clinic_member(${a.clinicId}::uuid, id) FROM clinic_memberships
              WHERE clinic_id = ${a.clinicId} AND user_id = ${guest}`,
  );
  // The used invitation, and one left waiting from before.
  expect(await accept(guest)).toBe(0);
  await s.control`
    INSERT INTO clinic_invites (clinic_id, email, full_name, role, invited_by, status)
    VALUES (${a.clinicId}, ${email}, 'Test Guest', 'owner', ${a.ownerId}, 'pending')`;
  await accept(guest);
  expect(await memberships(guest)).toEqual([
    { clinic_id: a.clinicId, role: 'receptionist', active: false },
  ]);
  // The owner inviting them again is a new decision, and lets them back in.
  expect(await invite('nurse')).toEqual([{ outcome: 'member' }]);
  expect(await memberships(guest)).toEqual([
    { clinic_id: a.clinicId, role: 'nurse', active: true },
  ]);
});

it('nobody but the owner can invite, and nobody can write themselves in', async () => {
  await expect(invite('receptionist', email, a.doctorId)).rejects.toMatchObject({ code: '42501' });
  const guest = await signUp(email);
  await expect(invite('owner', email, guest)).rejects.toMatchObject({ code: '42501' });
  for (const userId of [guest, a.doctorId]) {
    await expect(
      as(
        userId,
        (q) => q`INSERT INTO clinic_memberships (clinic_id, user_id, role)
                 VALUES (${a.clinicId}, ${guest}, 'receptionist')`,
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      as(
        userId,
        (q) => q`INSERT INTO clinic_invites (clinic_id, email, full_name, role, invited_by)
                 VALUES (${a.clinicId}, ${email}, 'Test Guest', 'owner', ${userId})`,
      ),
    ).rejects.toMatchObject({ code: '42501' });
  }
  expect(await memberships(guest)).toEqual([]);
});
