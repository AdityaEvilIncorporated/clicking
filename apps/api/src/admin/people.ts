// Admin people: invite, set level, reset authenticator, remove (T-070). Super Admin only.
// The rules (last Super Admin, sessions, invitations) live in control migrations 0014 and 0047.
import { withUser, type Tx } from '@clinic-os/db/client';
import {
  ADMIN_INVITE_LEVELS,
  adminInvites,
  adminStaff,
  firstSuperAdmin,
  users,
} from '@clinic-os/db/schema';
import { assertSuperAdmin, type AdminLevel } from '@clinic-os/station/auth';
import { and, asc, eq, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { writeAudit } from './audit';
import { fail, handleError, needControlDb, UuidSchema, type AdminRouter, type C } from './shared';

const LevelSchema = z.enum(ADMIN_INVITE_LEVELS);
const InviteSchema = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  level: LevelSchema,
});
const SetLevelSchema = z.strictObject({ level: LevelSchema });

const REFUSALS: Record<string, string> = {
  first_super_admin: 'Nobody can remove the first Super Admin or change their level.',
  last_super_admin: 'There must always be one Super Admin. Make someone else Super Admin first.',
  self_reset: 'Ask another Super Admin to reset your authenticator.',
  already_admin: 'This person already has access. Change their level instead.',
};

/** The migration's own refusals carry a hint; everything else is handled as usual. */
function handlePeopleError(c: C, err: unknown): Response {
  const hint =
    err instanceof Error ? (err.cause as { hint?: string } | undefined)?.hint : undefined;
  if (hint === 'not_super_admin') return fail(c, 403, 'FORBIDDEN', 'Super admin only');
  const message = hint ? REFUSALS[hint] : undefined;
  if (hint && message) return fail(c, 409, hint.toUpperCase(), message);
  return handleError(c, err);
}

const levelOf = sql<AdminLevel>`CASE WHEN ${users.is_super_admin} THEN 'super_admin' ELSE ${adminStaff.level} END`;

async function findAdmin(tx: Tx, userId: string) {
  const [person] = await tx
    .select({ level: levelOf, two_factor_enabled: users.two_factor_enabled })
    .from(users)
    .leftJoin(adminStaff, eq(adminStaff.user_id, users.id))
    .where(
      and(eq(users.id, userId), or(eq(users.is_super_admin, true), isNotNull(adminStaff.user_id))),
    );
  return person;
}

/** One change to admin people: lock, then `fn`. false = nothing to change, so answer 404. */
async function changePeople(
  c: C,
  fn: (tx: Tx, actorId: string) => Promise<boolean>,
): Promise<Response> {
  try {
    const { userId } = assertSuperAdmin(c.get('session') ?? null);
    const done = await withUser(needControlDb(c), { userId }, async (tx) => {
      await tx.execute(sql`SELECT app.begin_admin_people_change()`);
      return fn(tx, userId);
    });
    return done ? c.json({ ok: true }) : fail(c, 404, 'NOT_FOUND', 'Not found');
  } catch (err) {
    return handlePeopleError(c, err);
  }
}

const run = (tx: Tx, call: SQL) => tx.execute(sql`SELECT ${call}`);

export function registerPeopleRoutes(r: AdminRouter): void {
  r.get('/api/admin/people', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const result = await withUser(needControlDb(c), { userId }, async (tx) => {
        const people = await tx
          .select({
            user_id: users.id,
            name: users.full_name,
            email: users.email,
            level: levelOf,
            two_factor_enabled: users.two_factor_enabled,
            is_first: sql<boolean>`${firstSuperAdmin.user_id} IS NOT NULL`,
          })
          .from(users)
          .leftJoin(adminStaff, eq(adminStaff.user_id, users.id))
          .leftJoin(firstSuperAdmin, eq(firstSuperAdmin.user_id, users.id))
          .where(or(eq(users.is_super_admin, true), isNotNull(adminStaff.user_id)))
          .orderBy(asc(users.created_at), asc(users.id));
        const invites = await tx
          .select({
            id: adminInvites.id,
            email: adminInvites.email,
            level: adminInvites.level,
            expires_at: adminInvites.expires_at,
            expired: sql<boolean>`${adminInvites.expires_at} <= now()`,
          })
          .from(adminInvites)
          .where(eq(adminInvites.status, 'pending'))
          .orderBy(asc(adminInvites.created_at));
        return { people: people.map((p) => ({ ...p, is_you: p.user_id === userId })), invites };
      });
      return c.json({ ok: true, ...result });
    } catch (err) {
      return handlePeopleError(c, err);
    }
  });

  r.post('/api/admin/people/invites', async (c) =>
    changePeople(c, async (tx, actorId) => {
      const input = InviteSchema.parse(await c.req.json().catch(() => ({})));
      const id = crypto.randomUUID();
      await run(tx, sql`app.invite_admin(${id}::uuid, ${input.email}, ${input.level})`);
      await writeAudit(tx, {
        actorId,
        action: 'admin.invited',
        target: `admin_invite:${id}`,
        before: null,
        after: { level: input.level },
      });
      return true;
    }),
  );

  r.delete('/api/admin/people/invites/:id', async (c) =>
    changePeople(c, async (tx, actorId) => {
      const id = UuidSchema.parse(c.req.param('id'));
      const [invite] = await tx
        .select({ level: adminInvites.level })
        .from(adminInvites)
        .where(and(eq(adminInvites.id, id), eq(adminInvites.status, 'pending')));
      if (!invite) return false;
      await run(tx, sql`app.revoke_admin_invite(${id}::uuid)`);
      await writeAudit(tx, {
        actorId,
        action: 'admin.invite_cancelled',
        target: `admin_invite:${id}`,
        before: { level: invite.level },
        after: null,
      });
      return true;
    }),
  );

  // In the next three the history row comes first: a Super Admin who lowers or removes themselves
  // could not write it afterwards. Both are saved together or not at all.
  r.put('/api/admin/people/:id/level', async (c) =>
    changePeople(c, async (tx, actorId) => {
      const id = UuidSchema.parse(c.req.param('id'));
      const { level } = SetLevelSchema.parse(await c.req.json().catch(() => ({})));
      const person = await findAdmin(tx, id);
      if (!person) return false;
      if (person.level === level) return true;
      await writeAudit(tx, {
        actorId,
        action: 'admin.level_changed',
        target: `admin:${id}`,
        before: { level: person.level },
        after: { level },
      });
      await run(tx, sql`app.set_admin_level(${id}::uuid, ${level})`);
      return true;
    }),
  );

  r.post('/api/admin/people/:id/reset-authenticator', async (c) =>
    changePeople(c, async (tx, actorId) => {
      const id = UuidSchema.parse(c.req.param('id'));
      const person = await findAdmin(tx, id);
      if (!person) return false;
      await writeAudit(tx, {
        actorId,
        action: 'admin.authenticator_reset',
        target: `admin:${id}`,
        before: { authenticator: person.two_factor_enabled },
        after: { authenticator: false },
      });
      await run(tx, sql`app.reset_admin_authenticator(${id}::uuid)`);
      return true;
    }),
  );

  r.delete('/api/admin/people/:id', async (c) =>
    changePeople(c, async (tx, actorId) => {
      const id = UuidSchema.parse(c.req.param('id'));
      const person = await findAdmin(tx, id);
      if (!person) return false;
      await writeAudit(tx, {
        actorId,
        action: 'admin.removed',
        target: `admin:${id}`,
        before: { level: person.level },
        after: null,
      });
      await run(tx, sql`app.remove_admin(${id}::uuid)`);
      return true;
    }),
  );
}
