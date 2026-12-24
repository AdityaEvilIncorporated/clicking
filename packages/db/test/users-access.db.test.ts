import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asRole, buildWorld, openStack, type World } from './world';

/* Who may read which rows of `users`, before and after control migration 0026 (T-127). */
const s = openStack();
const supportId = randomUUID();
const editorId = randomUUID();
let w: World;

beforeAll(async () => {
  w = await buildWorld(s);
  for (const [id, level] of [
    [supportId, 'support'],
    [editorId, 'editor'],
  ] as const) {
    await s.control`INSERT INTO users (id, email, full_name)
                    VALUES (${id}, ${`${id}@example.test`}, 'Test Admin')`;
    await s.control`INSERT INTO admin_staff (user_id, level) VALUES (${id}, ${level})`;
  }
});
afterAll(() => s.end());

const OLD_RULE = `(SELECT app.admin_level()) = 'support'
  AND id IN (SELECT m.user_id FROM clinic_memberships m)`;

const visible = (userId: string | null, clinicId: string | null) =>
  asRole(s.controlApp, { userId, clinicId }, async (q) =>
    (await q<{ id: string }[]>`SELECT id FROM users ORDER BY id`).map((r) => r.id),
  );
const ids = async (rows: PromiseLike<Iterable<unknown>>) =>
  [...(await rows)].map((r) => (r as { id: string }).id);

describe('who can read users', () => {
  it('gives every kind of caller exactly the rows they had', async () => {
    const all = await ids(s.control`SELECT id FROM users ORDER BY id`);
    const members = await ids(
      s.control`SELECT DISTINCT user_id AS id FROM clinic_memberships ORDER BY id`,
    );
    const inA = await ids(
      s.control`SELECT user_id AS id FROM clinic_memberships WHERE clinic_id = ${w.a.clinicId}
                 ORDER BY id`,
    );
    const a = w.a.clinicId;
    const cases: [string, string | null, string | null, string[]][] = [
      ['owner in their clinic', w.a.ownerId, a, inA],
      ['doctor in their clinic', w.a.doctorId, a, inA],
      ['doctor, no clinic chosen', w.a.doctorId, null, [w.a.doctorId]],
      ["doctor asking for another's clinic", w.b.doctorId, a, [w.b.doctorId]],
      ['person without a clinic', w.outsiderId, a, [w.outsiderId]],
      ['editor', editorId, null, [editorId]],
      ['support', supportId, null, [...members, supportId].sort()],
      ['Super Admin', w.superAdminId, null, all],
      ['nobody signed in', null, null, []],
      ['nobody signed in, naming a clinic', null, a, []],
    ];
    const read = async () => {
      const seen: Record<string, string[]> = {};
      for (const [who, userId, clinicId] of cases) seen[who] = await visible(userId, clinicId);
      return seen;
    };
    const now = await read();
    expect(now).toEqual(Object.fromEntries(cases.map(([who, , , rows]) => [who, rows])));

    // The rule as it was before, for the same people.
    const [rule] = await s.control`
      SELECT qual FROM pg_policies WHERE tablename = 'users' AND policyname = 'app_support_read'`;
    const set = (qual: string) =>
      s.control.unsafe(`ALTER POLICY app_support_read ON users USING (${qual})`);
    await set(OLD_RULE);
    try {
      expect(await read()).toEqual(now);
    } finally {
      await set(String(rule?.qual));
    }
  });

  it("does not go through any clinic's members when a doctor reads their own row", async () => {
    const plan = await asRole(
      s.controlApp,
      { userId: w.a.doctorId, clinicId: w.a.clinicId },
      async (q) =>
        q.unsafe(`EXPLAIN (ANALYZE, FORMAT JSON) SELECT id FROM users
                   WHERE id = '${w.a.doctorId}'`),
    );
    const scans: number[] = [];
    const walk = (node: Record<string, unknown>) => {
      if (node['Relation Name'] === 'clinic_memberships') scans.push(Number(node['Actual Loops']));
      for (const child of (node.Plans ?? []) as Record<string, unknown>[]) walk(child);
    };
    const [top] = plan[0]?.['QUERY PLAN'] as { Plan: Record<string, unknown> }[];
    if (top) walk(top.Plan);
    expect(scans.length).toBeGreaterThan(0);
    expect(scans.every((loops) => loops === 0)).toBe(true);
  });
});
