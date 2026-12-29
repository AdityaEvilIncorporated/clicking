// Public Contact Us enquiries (landing page) and in-app Problem Reports (all clinic roles).
// Zero PHI: staff are reminded never to include patient names, phone numbers, or clinical details.
// Never logs names, emails, phones, subjects, or message bodies.
import { withUser } from '@clinic-os/db/client';
import { clinics, supportSubmissions } from '@clinic-os/db/schema';
import { assertClinicRole, assertSignedIn, AuthError } from '@clinic-os/station/auth';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AuthRouteVariables } from './auth-routes';

type C = Context<{ Variables: AuthRouteVariables }>;

const ALL_CLINIC_ROLES = ['owner', 'doctor', 'receptionist', 'nurse', 'lab'] as const;

const PublicContactSchema = z.strictObject({
  name: z.string().trim().min(1, 'Enter your name').max(120),
  clinic_name: z.string().trim().max(160).optional(),
  phone: z.string().trim().max(32).optional(),
  email: z.string().trim().max(160).optional(),
  category: z.enum(['demo', 'pricing', 'general']).default('demo'),
  subject: z.string().trim().max(160).optional(),
  message: z.string().trim().min(1, 'Enter a short message').max(2000),
  /** Hidden honeypot field: real people leave this empty. */
  website: z.string().max(200).optional(),
});

const ProblemReportSchema = z.strictObject({
  category: z
    .enum(['bug', 'billing_print', 'scribe', 'appointments', 'lab', 'reception', 'other'])
    .default('bug'),
  urgency: z.enum(['normal', 'urgent']).default('normal'),
  error_ref: z.string().trim().max(40).optional(),
  subject: z.string().trim().min(1, 'Enter a short summary').max(160),
  message: z.string().trim().min(1, 'Describe what happened').max(2000),
  page_path: z.string().trim().max(300).optional(),
});

const DEFAULT_SUBJECT: Record<'demo' | 'pricing' | 'general', string> = {
  demo: 'Demo request',
  pricing: 'Pricing enquiry',
  general: 'Contact enquiry',
};

const EMAIL_CHECK = z.email();

function cleanPagePath(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? '';
  if (!withoutQuery.startsWith('/')) return null;
  return withoutQuery.slice(0, 200);
}

function handleError(c: C, err: unknown): Response {
  if (err instanceof AuthError) {
    return c.json({ ok: false, code: err.code, error: err.message }, err.status);
  }
  if (err instanceof z.ZodError) {
    const issue = err.issues[0];
    const message =
      issue && issue.code !== 'invalid_type' && issue.code !== 'unrecognized_keys'
        ? issue.message
        : 'Check the details you entered and try again.';
    return c.json({ ok: false, code: 'VALIDATION_ERROR', error: message }, 400);
  }
  return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Unexpected server error' }, 500);
}

export function registerSupportRoutes<E extends { Variables: AuthRouteVariables }>(
  app: Hono<E>,
): void {
  // Unauthenticated landing-page Contact Us form. Rate-limited via OPEN_ROUTES in web-protection.ts.
  app.post('/api/public/contact', async (c) => {
    try {
      const raw: unknown = await c.req.json().catch(() => null);
      const parsed = PublicContactSchema.parse(raw);

      if (parsed.website && parsed.website.trim().length > 0) {
        return c.json({ ok: true, id: null }, 201);
      }

      const phone = parsed.phone?.trim() || null;
      const emailRaw = parsed.email?.trim() || null;
      if (emailRaw && !EMAIL_CHECK.safeParse(emailRaw).success) {
        return c.json(
          { ok: false, code: 'INVALID_EMAIL', error: 'Enter a valid email address.' },
          400,
        );
      }
      if (!phone && !emailRaw) {
        return c.json(
          {
            ok: false,
            code: 'contact_required',
            error: 'Enter a phone number or email address.',
          },
          400,
        );
      }

      const ctx = c as unknown as C;
      const dbs = ctx.get('dbs');
      if (!dbs) {
        return c.json(
          { ok: false, code: 'DB_NOT_CONFIGURED', error: 'Contact form is unavailable right now.' },
          503,
        );
      }

      const subject = parsed.subject?.trim() || DEFAULT_SUBJECT[parsed.category];
      const rows = await dbs.control.db.execute<Record<string, unknown>>(sql`
        SELECT app.submit_public_contact(
          ${parsed.name},
          ${parsed.clinic_name?.trim() || null},
          ${phone},
          ${emailRaw},
          ${parsed.category},
          ${subject},
          ${parsed.message}
        ) AS id
      `);
      const id = typeof rows[0]?.id === 'string' ? rows[0].id : null;
      return c.json({ ok: true, id }, 201);
    } catch (err) {
      return handleError(c as unknown as C, err);
    }
  });

  // Authenticated clinic staff problem report (all 5 roles, including while clinic is paused).
  app.post('/api/support/reports', async (c) => {
    try {
      const session = c.get('session') ?? null;
      const { userId, clinicId, role } = assertClinicRole(session, ALL_CLINIC_ROLES);
      const raw: unknown = await c.req.json().catch(() => null);
      const parsed = ProblemReportSchema.parse(raw);

      const dbs = c.get('dbs');
      if (!dbs) {
        return c.json(
          { ok: false, code: 'DB_NOT_CONFIGURED', error: 'Reporting is unavailable right now.' },
          503,
        );
      }

      const reporterName =
        session?.user.full_name?.trim() || session?.user.email?.trim() || 'Clinic staff';
      const reporterEmail = session?.user.email?.trim() || null;
      const pagePath = cleanPagePath(parsed.page_path);
      const errorRef = parsed.error_ref?.trim() || null;

      const saved = await withUser(dbs.control.db, { userId }, async (tx) => {
        const [clinicRow] = await tx
          .select({ name: clinics.name })
          .from(clinics)
          .where(eq(clinics.id, clinicId));

        const [row] = await tx
          .insert(supportSubmissions)
          .values({
            kind: 'problem',
            status: 'open',
            urgency: parsed.urgency,
            error_ref: errorRef,
            clinic_id: clinicId,
            user_id: userId,
            reporter_role: role,
            reporter_name: reporterName.slice(0, 120),
            reporter_email: reporterEmail ? reporterEmail.slice(0, 160) : null,
            clinic_name: clinicRow?.name ? clinicRow.name.slice(0, 160) : null,
            category: parsed.category,
            page_path: pagePath,
            subject: parsed.subject,
            message: parsed.message,
          })
          .returning({
            id: supportSubmissions.id,
            urgency: supportSubmissions.urgency,
            error_ref: supportSubmissions.error_ref,
            created_at: supportSubmissions.created_at,
          });
        return row;
      });

      if (!saved) {
        return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Could not save report' }, 500);
      }
      return c.json(
        {
          ok: true,
          id: saved.id,
          urgency: saved.urgency,
          error_ref: saved.error_ref,
          created_at: saved.created_at,
        },
        201,
      );
    } catch (err) {
      return handleError(c as unknown as C, err);
    }
  });

  // Returns the caller's own last 20 problem reports (scoped by app_staff_own_read RLS).
  app.get('/api/support/my-reports', async (c) => {
    try {
      const s = assertSignedIn(c.get('session') ?? null);
      const dbs = c.get('dbs');
      if (!dbs) {
        return c.json(
          { ok: false, code: 'DB_NOT_CONFIGURED', error: 'Reports are unavailable right now.' },
          503,
        );
      }

      const items = await withUser(dbs.control.db, { userId: s.user.id }, (tx) =>
        tx
          .select({
            id: supportSubmissions.id,
            status: supportSubmissions.status,
            urgency: supportSubmissions.urgency,
            error_ref: supportSubmissions.error_ref,
            category: supportSubmissions.category,
            page_path: supportSubmissions.page_path,
            subject: supportSubmissions.subject,
            admin_note: supportSubmissions.admin_note,
            created_at: supportSubmissions.created_at,
            updated_at: supportSubmissions.updated_at,
          })
          .from(supportSubmissions)
          .where(
            and(eq(supportSubmissions.kind, 'problem'), eq(supportSubmissions.user_id, s.user.id)),
          )
          .orderBy(desc(supportSubmissions.created_at), desc(supportSubmissions.id))
          .limit(20),
      );

      return c.json({ ok: true, items });
    } catch (err) {
      return handleError(c as unknown as C, err);
    }
  });
}
