import { withClinic } from '@clinic-os/db/client';
import { patients } from '@clinic-os/db/schema';
import { eq, sql } from 'drizzle-orm';
import { createApp } from '../../src/index';
import { withRequestDbs } from '../../src/db';

/*
 * Test-only Worker (never deployed): proves postgres.js over Workers TCP sockets keeps the RLS
 * contract inside workerd (T-015), and that the T-018 router (decrypt the clinic's patient DB
 * URL with WebCrypto, membership + mirror freshness check) works there. Driven by
 * apps/api/test/workers-rls.db.test.ts against the throwaway local test databases, with the
 * clinic_app role. Synthetic ids only.
 */
interface ProbeEnv {
  CONTROL_DATABASE_URL?: string;
  DEFAULT_PATIENT_DATABASE_URL?: string;
  CLINIC_DB_ENCRYPTION_KEY?: string;
  AUTH_DATABASE_URL?: string;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
  APP_ENV?: string;
  AUTH_OTP_PROVIDER?: string;
}

// /real/*: the real API app with the real session middleware (Better Auth on the control plane,
// test OTP inbox), exactly as the Worker serves it (T-009).
const realApi = createApp();

export default {
  async fetch(request: Request, env: ProbeEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // /app/*: the real API app (per-request DB, dock entitlements via has_dock) with a test
    // auth middleware that takes the clinic context from headers. Test-only, never deployed.
    if (url.pathname.startsWith('/real/')) {
      const inner = new Request(new URL(url.pathname.slice(5) + url.search, url), request);
      return realApi.fetch(inner, env, ctx);
    }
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
      const urls = {
        control: env.CONTROL_DATABASE_URL,
        defaultPatient: env.DEFAULT_PATIENT_DATABASE_URL,
        encryptionKey: env.CLINIC_DB_ENCRYPTION_KEY,
      };
      const result = await withRequestDbs(urls, ctx, async ({ clinicDb }) => {
        // Through the router: membership check, mirror refresh, the clinic's own patient DB.
        const own = await clinicDb.withClinic({ userId, clinicId }, (tx) =>
          tx.select({ clinicId: patients.clinic_id }).from(patients),
        );
        const foreign = await clinicDb.withClinic({ userId, clinicId }, (tx) =>
          tx.select({ id: patients.id }).from(patients).where(eq(patients.id, foreignPatientId)),
        );
        // Bypassing the router's membership check: RLS in the patient DB still says no.
        const db = await clinicDb.getClinicDb(clinicId);
        const otherClinic = await withClinic(db, { userId, clinicId: otherClinicId }, (tx) =>
          tx.select({ id: patients.id }).from(patients),
        );
        const routerRefusal = await clinicDb
          .withClinic({ userId, clinicId: otherClinicId }, (tx) => tx.select().from(patients))
          .then(
            () => 'allowed',
            (err: unknown) => (err as { code?: string }).code ?? 'error',
          );
        // Same single connection, outside any transaction: nothing may leak.
        const after = await db.select({ id: patients.id }).from(patients);
        const settings = await db.execute<{ clinic: string | null; role: string; db: string }>(
          sql`SELECT current_setting('app.clinic_id', true) AS clinic, current_user AS role,
                     current_database() AS db`,
        );
        return {
          ownClinicIds: [...new Set(own.map((r) => r.clinicId))],
          ownCount: own.length,
          foreignCount: foreign.length,
          otherClinicCount: otherClinic.length,
          routerRefusal,
          database: settings[0]?.db ?? null,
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
