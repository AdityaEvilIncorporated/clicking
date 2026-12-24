// What the signed-in person may do in the admin, and taking up an invitation (T-070).
import { withUser } from '@clinic-os/db/client';
import { assertAdmin, assertSignedIn } from '@clinic-os/station/auth';
import { sql } from 'drizzle-orm';
import { handleError, needControlDb, type AdminRouter } from './shared';

export function registerAccessRoutes(r: AdminRouter): void {
  r.get('/api/admin/access', (c) => {
    try {
      const { userId, level } = assertAdmin(c.get('session') ?? null, 'admin.open');
      return c.json({ ok: true, user_id: userId, level });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // No authenticator yet at this point: the level opens nothing until one is set up. The database
  // function writes the history row itself, because the person had no admin level before it.
  r.post('/api/admin/access/accept', async (c) => {
    try {
      const { user } = assertSignedIn(c.get('session') ?? null);
      const rows = await withUser(needControlDb(c), { userId: user.id }, (tx) =>
        tx.execute<{ level: string | null }>(sql`SELECT app.accept_admin_invite() AS level`),
      );
      return c.json({ ok: true, accepted: Boolean(rows[0]?.level) });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
