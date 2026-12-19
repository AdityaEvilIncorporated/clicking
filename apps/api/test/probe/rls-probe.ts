import { withClinic } from '@clinic-os/db/client';
import { patients } from '@clinic-os/db/schema';
import { eq, sql } from 'drizzle-orm';
import { createApp } from '../../src/index';
import { withRequestDb } from '../../src/db';

/*
 * Test-only Worker (never deployed): proves postgres.js over Workers TCP sockets keeps the RLS
 * contract inside workerd (T-015). Driven by apps/api/test/workers-rls.db.test.ts against the
 * throwaway local test database, with the clinic_app role. Synthetic ids only.
 */
interface ProbeEnv {
  DATABASE_URL?: string;
}

export default {
  async fetch(request: Request, env: ProbeEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // /app/*: the real API app (per-request DB, dock entitlements via has_dock) with a test
    // auth middleware that takes the clinic context from headers. Test-only, never deployed.
    if (url.pathname.startsWith('/app/')) {
      const api = createApp({
        auth: async (c, next) => {
          c.set('clinic', {
            userId: c.req.header('x-test-user') ?? '',
            clinicId: c.req.header('x-test-clinic') ?? '',
          });
          await next();
        },
      });
      const inner = new Request(new URL(url.pathname.slice(4) + url.search, url), request);
      return api.fetch(inner, env, ctx);
    }
    const q = url.searchParams;
    const userId = q.get('user') ?? '';
    const clinicId = q.get('clinic') ?? '';
    const otherClinicId = q.get('otherClinic') ?? '';
    const foreignPatientId = q.get('foreignPatient') ?? '';
    try {
      const result = await withRequestDb(env.DATABASE_URL, ctx, async ({ db }) => {
        const own = await withClinic(db, { userId, clinicId }, (tx) =>
          tx.select({ clinicId: patients.clinic_id }).from(patients),
        );
        const foreign = await withClinic(db, { userId, clinicId }, (tx) =>
          tx.select({ id: patients.id }).from(patients).where(eq(patients.id, foreignPatientId)),
        );
        const otherClinic = await withClinic(db, { userId, clinicId: otherClinicId }, (tx) =>
          tx.select({ id: patients.id }).from(patients),
        );
        // Same single connection, outside any transaction: nothing may leak.
        const after = await db.select({ id: patients.id }).from(patients);
        const settings = await db.execute<{ clinic: string | null; role: string }>(
          sql`SELECT current_setting('app.clinic_id', true) AS clinic, current_user AS role`,
        );
        return {
          ownClinicIds: [...new Set(own.map((r) => r.clinicId))],
          ownCount: own.length,
          foreignCount: foreign.length,
          otherClinicCount: otherClinic.length,
          afterCount: after.length,
          clinicSettingAfter: settings[0]?.clinic ?? null,
          role: settings[0]?.role ?? null,
          runtime: typeof navigator === 'undefined' ? 'unknown' : navigator.userAgent,
        };
      });
      return Response.json(result);
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : 'error' },
        { status: 500 },
      );
    }
  },
};
