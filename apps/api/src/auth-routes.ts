import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { createDb, type DbHandle } from '@clinic-os/db';
import {
  AuthError,
  CompleteOnboardingSchema,
  InMemoryTestOtpInbox,
  StubWhatsAppOtpProvider,
  TestEmailOtpProvider,
  UnconfiguredEmailOtpProvider,
  assertClinicRole,
  completeClinicOnboarding,
  createClinicAuth,
  generateNumericOtp,
  getAuthenticatedContext,
  getClinicBootstrapState,
  normalizeIndianPhone,
  type ClinicAuth,
  type WhatsAppOtpProvider,
} from '@clinic-os/station/auth';

export interface ApiRuntime {
  auth: ClinicAuth;
  appDbHandle: DbHandle;
  authDbHandle: DbHandle;
  whatsAppOtpProvider: WhatsAppOtpProvider;
  testOtpInbox: InMemoryTestOtpInbox | null;
}

export interface CreateApiAppOptions {
  runtime?: ApiRuntime;
  /** Optional lazy resolver used in production/dev when env vars are set. */
  resolveRuntime?: () => ApiRuntime | null;
}

const SelectWorkspaceSchema = z.strictObject({
  clinic_id: z.uuid(),
});

const SendWhatsAppOtpSchema = z.strictObject({
  phone: z.string().trim().min(8),
  clinic_name: z.string().trim().max(120).optional(),
});

function buildClinicCookie(clinicId: string): string {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `clinic_os_clinic_id=${encodeURIComponent(clinicId)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`;
}

function handleAuthError(c: Context, err: unknown): Response {
  if (err instanceof AuthError) {
    return c.json({ ok: false, code: err.code, error: err.message }, err.status);
  }
  if (err instanceof z.ZodError) {
    return c.json(
      { ok: false, code: 'VALIDATION_ERROR', error: err.issues[0]?.message ?? 'Invalid input' },
      400,
    );
  }
  return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Unexpected server error' }, 500);
}

let cachedDefaultRuntime: ApiRuntime | null | undefined;

export function resolveRuntimeFromEnv(): ApiRuntime | null {
  if (cachedDefaultRuntime !== undefined) {
    return cachedDefaultRuntime;
  }

  const databaseUrl = process.env.DATABASE_URL?.trim();
  const authDatabaseUrl = process.env.AUTH_DATABASE_URL?.trim();
  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  const baseURL = process.env.BETTER_AUTH_URL?.trim() || 'http://127.0.0.1:8787';

  if (!databaseUrl || !authDatabaseUrl || !secret) {
    cachedDefaultRuntime = null;
    return null;
  }

  const appDbHandle = createDb(databaseUrl);
  const authDbHandle = createDb(authDatabaseUrl);
  const allowTestOtp = process.env.NODE_ENV !== 'production';
  const testOtpInbox = allowTestOtp ? new InMemoryTestOtpInbox() : null;
  const emailOtpProvider = testOtpInbox
    ? new TestEmailOtpProvider(testOtpInbox)
    : new UnconfiguredEmailOtpProvider();
  const whatsAppOtpProvider = new StubWhatsAppOtpProvider(testOtpInbox ?? undefined);

  const webOrigin = process.env.WEB_ORIGIN?.trim() || 'http://localhost:5173';
  const auth = createClinicAuth({
    authDb: authDbHandle.db,
    secret,
    baseURL,
    trustedOrigins: [webOrigin, 'http://127.0.0.1:5173'],
    emailOtpProvider,
  });

  cachedDefaultRuntime = {
    auth,
    appDbHandle,
    authDbHandle,
    whatsAppOtpProvider,
    testOtpInbox,
  };
  return cachedDefaultRuntime;
}

export function createApiApp(options: CreateApiAppOptions = {}): Hono {
  const app = new Hono();

  app.get('/', (c) => c.json({ ok: true, service: 'api', message: 'Hello from api' }));
  app.get('/health', (c) => c.json({ ok: true }));

  const getRuntime = (): ApiRuntime | null =>
    options.runtime ?? (options.resolveRuntime ? options.resolveRuntime() : resolveRuntimeFromEnv());

  app.use(
    '/api/*',
    cors({
      origin: process.env.WEB_ORIGIN?.trim() || 'http://localhost:5173',
      credentials: true,
      allowHeaders: ['Content-Type', 'Authorization', 'X-Clinic-Id'],
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    }),
  );

  // Local/test-only OTP inspection endpoint (never exposed in production).
  app.get('/api/auth/test-otp', (c) => {
    if (process.env.NODE_ENV === 'production') {
      return c.json({ ok: false, error: 'Not found' }, 404);
    }
    const runtime = getRuntime();
    if (!runtime?.testOtpInbox) {
      return c.json({ ok: false, error: 'Test OTP inbox unavailable' }, 404);
    }
    const channel = c.req.query('channel') === 'whatsapp' ? 'whatsapp' : 'email';
    const recipient = c.req.query('recipient')?.trim();
    if (!recipient) {
      return c.json({ ok: false, error: 'recipient query param required' }, 400);
    }
    const entry = runtime.testOtpInbox.peek(channel, recipient);
    if (!entry) {
      return c.json({ ok: false, error: 'No OTP captured for recipient' }, 404);
    }
    return c.json({ ok: true, otp: entry.otp, purpose: entry.purpose });
  });

  // WhatsApp OTP send route behind the WhatsAppOtpProvider interface (stubbed until WABA).
  app.post('/api/auth/whatsapp-otp/send', async (c) => {
    const runtime = getRuntime();
    if (!runtime) {
      return c.json({ ok: false, error: 'Auth service not configured' }, 503);
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON body' }, 400);
    }
    const parsed = SendWhatsAppOtpSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid phone' }, 400);
    }
    const phone = normalizeIndianPhone(parsed.data.phone);
    if (!/^\+[1-9][0-9]{7,14}$/.test(phone)) {
      return c.json({ ok: false, error: 'Enter a valid +91 mobile number' }, 400);
    }
    if (!runtime.whatsAppOtpProvider.isConfigured() && process.env.NODE_ENV === 'production') {
      return c.json(
        {
          ok: false,
          code: 'WABA_NOT_CONFIGURED',
          error: 'WhatsApp OTP is pending Meta WABA verification; please sign in with Email OTP.',
        },
        501,
      );
    }

    const otp = generateNumericOtp(6);
    const result = await runtime.whatsAppOtpProvider.sendOtp({
      phone,
      otp,
      ...(parsed.data.clinic_name ? { clinicName: parsed.data.clinic_name } : {}),
    });
    return c.json({
      ok: true,
      provider: runtime.whatsAppOtpProvider.name,
      status: result.status,
      providerMessageId: result.providerMessageId,
    });
  });

  app.all('/api/auth/*', async (c) => {
    const runtime = getRuntime();
    if (!runtime) {
      return c.json({ ok: false, error: 'Auth database is not configured' }, 503);
    }
    return runtime.auth.handler(c.req.raw);
  });

  app.get('/api/me', async (c) => {
    const runtime = getRuntime();
    if (!runtime) {
      return c.json({ ok: false, error: 'Database is not configured' }, 503);
    }
    const ctx = await getAuthenticatedContext(
      runtime.auth,
      runtime.appDbHandle.db,
      c.req.raw.headers,
    );
    if (!ctx) {
      return c.json({ ok: false, code: 'UNAUTHENTICATED', error: 'Sign in required' }, 401);
    }
    return c.json({ ok: true, ...ctx });
  });

  app.post('/api/workspaces/select', async (c) => {
    const runtime = getRuntime();
    if (!runtime) {
      return c.json({ ok: false, error: 'Database is not configured' }, 503);
    }
    try {
      const ctx = await getAuthenticatedContext(
        runtime.auth,
        runtime.appDbHandle.db,
        c.req.raw.headers,
      );
      if (!ctx) {
        throw new AuthError(401, 'UNAUTHENTICATED', 'Sign in required');
      }
      const parsed = SelectWorkspaceSchema.parse(await c.req.json());
      const membership = ctx.memberships.find((m) => m.clinic_id === parsed.clinic_id);
      if (!membership) {
        throw new AuthError(403, 'FORBIDDEN', 'You do not have access to this clinic');
      }
      c.header('Set-Cookie', buildClinicCookie(membership.clinic_id));
      return c.json({
        ok: true,
        activeClinicId: membership.clinic_id,
        activeRole: membership.role,
      });
    } catch (err) {
      return handleAuthError(c, err);
    }
  });

  app.post('/api/onboarding/complete', async (c) => {
    const runtime = getRuntime();
    if (!runtime) {
      return c.json({ ok: false, error: 'Database is not configured' }, 503);
    }
    try {
      const ctx = await getAuthenticatedContext(
        runtime.auth,
        runtime.appDbHandle.db,
        c.req.raw.headers,
      );
      if (!ctx) {
        throw new AuthError(401, 'UNAUTHENTICATED', 'Sign in required');
      }
      const input = CompleteOnboardingSchema.parse(await c.req.json());
      const result = await completeClinicOnboarding(runtime.appDbHandle.db, ctx.user.id, input);
      c.header('Set-Cookie', buildClinicCookie(result.clinic.id));
      return c.json({ ok: true, ...result }, 201);
    } catch (err) {
      return handleAuthError(c, err);
    }
  });

  app.get('/api/clinic/bootstrap', async (c) => {
    const runtime = getRuntime();
    if (!runtime) {
      return c.json({ ok: false, error: 'Database is not configured' }, 503);
    }
    try {
      const ctx = await getAuthenticatedContext(
        runtime.auth,
        runtime.appDbHandle.db,
        c.req.raw.headers,
      );
      const { userId, clinicId, role } = assertClinicRole(ctx, [
        'owner',
        'doctor',
        'receptionist',
        'nurse',
      ]);
      const state = await getClinicBootstrapState(runtime.appDbHandle.db, userId, clinicId);
      return c.json({
        ok: true,
        role,
        clinic: state.clinic,
        settings: state.settings,
        queueCount: state.queueCount,
      });
    } catch (err) {
      return handleAuthError(c, err);
    }
  });

  return app;
}
