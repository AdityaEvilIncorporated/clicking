import { createHmac, randomBytes } from 'node:crypto';
import {
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import { istEndOfDayAfterDays } from '@clinic-os/station/auth';
import { createMemoryRealtime } from '@clinic-os/station/realtime';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './index';

/*
 * T-156: clinic pause, cancel, resume, and manual-days payment due notice.
 * Proves:
 *  - Super Admin can pause / cancel / resume / send due notice with grace_days (1-90).
 *  - /api/me returns clinicAccess matching the live subscription state.
 *  - When paused/cancelled/expired past_due: clinical API routes return 402 CLINIC_ACCESS_STOPPED,
 *    app.dock_enabled() / /api/docks return empty, while /api/me, /api/docks, and /api/clinic-export
 *    remain accessible.
 *  - When past_due with unexpired grace_days: clinical routes keep working and /api/me reports
 *    kind: 'due_notice' with days_left.
 *  - Resuming clears notice fields and restores full access immediately.
 *  - Clinic A's pause never affects Clinic B.
 */

const SECRET = 'test-only-secret-not-used-anywhere-else-0123456789';
const ORIGIN = 'http://localhost:5173';
const s = openStack();
const app = createApp({
  databases: {
    controlUrl: CONTROL_APP_URL,
    defaultPatientUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    authUrl: CONTROL_AUTH_URL,
  },
  authEnv: {
    BETTER_AUTH_SECRET: SECRET,
    BETTER_AUTH_URL: 'http://localhost:8787',
    WEB_ORIGIN: ORIGIN,
    APP_ENV: 'test',
    AUTH_OTP_PROVIDER: 'test',
  },
  storage: createMemoryStorage(),
  realtime: createMemoryRealtime(),
  rateLimit: { enabled: false },
});

let w: World;

async function signIn(userId: string, opts?: { totp?: boolean }): Promise<string> {
  const token = randomBytes(24).toString('hex');
  await s.control`
    INSERT INTO sessions (user_id, token, expires_at, totp_verified_at)
    VALUES (${userId}, ${token}, now() + interval '1 day', ${opts?.totp ? new Date().toISOString() : null})`;
  const signature = createHmac('sha256', SECRET).update(token).digest('base64');
  return `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
}

async function req(
  cookie: string,
  method: string,
  path: string,
  opts?: { clinicId?: string; body?: unknown },
) {
  const headers: Record<string, string> = { cookie, origin: ORIGIN };
  if (opts?.clinicId) headers['x-clinic-id'] = opts.clinicId;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.request(path, {
    method,
    headers,
    ...(opts?.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
  let body: Record<string, any> = {};
  if (text) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
      body = JSON.parse(text) as Record<string, any>;
    } catch {
      body = { raw: text };
    }
  }
  return { status: res.status, body };
}

beforeAll(async () => {
  w = await buildWorld(s);
  // Ensure super admin has TOTP enabled so assertSuperAdmin passes.
  await s.control`UPDATE users SET two_factor_enabled = true WHERE id = ${w.superAdminId}`;
  // Give Clinic A and Clinic B a manual dock override to verify stopped overrides are also shut off.
  await s.control`
    INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
    VALUES (${w.a.clinicId}, 'reception-queue', true, 'override'),
           (${w.b.clinicId}, 'reception-queue', true, 'override')
    ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
});

afterAll(async () => {
  await s.end();
});

describe('clinic pause, cancel, and manual-days due notice (T-156)', () => {
  it('enforces due_notice, expiry, pause, cancel, resume, and clinic isolation', async () => {
    const adminCookie = await signIn(w.superAdminId, { totp: true });
    const ownerACookie = await signIn(w.a.ownerId);
    const doctorACookie = await signIn(w.a.doctorId);
    const doctorBCookie = await signIn(w.b.doctorId);

    // Rejects both grace_days and ends_at together.
    const conflict = await req(
      adminCookie,
      'PUT',
      `/api/admin/clinics/${w.a.clinicId}/subscription`,
      {
        body: {
          status: 'past_due',
          grace_days: 5,
          ends_at: istEndOfDayAfterDays(5),
        },
      },
    );
    expect(conflict.status).toBe(400);

    // Rejects grace_days outside 1..90.
    const badDays = await req(
      adminCookie,
      'PUT',
      `/api/admin/clinics/${w.a.clinicId}/subscription`,
      { body: { status: 'past_due', grace_days: 0 } },
    );
    expect(badDays.status).toBe(400);

    // 1. Send due notice with manual grace_days = 7.
    const notice = await req(
      adminCookie,
      'PUT',
      `/api/admin/clinics/${w.a.clinicId}/subscription`,
      {
        body: {
          status: 'past_due',
          grace_days: 7,
          notice_note: 'Please clear invoice #77',
          send_notice: true,
        },
      },
    );
    expect(notice.status).toBe(200);
    expect(notice.body.enabled_docks).toContain('reception-queue');
    expect(notice.body.subscription.access.kind).toBe('due_notice');
    expect(notice.body.subscription.access.days_left).toBe(7);

    // Clinic A keeps working during grace period, and /api/me reports due_notice.
    const meGrace = await req(doctorACookie, 'GET', '/api/me', { clinicId: w.a.clinicId });
    expect(meGrace.status).toBe(200);
    expect(meGrace.body.clinicAccess.kind).toBe('due_notice');
    expect(meGrace.body.clinicAccess.days_left).toBe(7);
    expect(meGrace.body.clinicAccess.notice_note).toBe('Please clear invoice #77');

    const patientsGrace = await req(doctorACookie, 'GET', '/api/patients', {
      clinicId: w.a.clinicId,
    });
    expect(patientsGrace.status).toBe(200);

    // 2. Pause Clinic A -> blocks clinical APIs + shuts down docks (including overrides).
    const paused = await req(
      adminCookie,
      'PUT',
      `/api/admin/clinics/${w.a.clinicId}/subscription`,
      { body: { status: 'paused', notice_note: 'Paused for maintenance' } },
    );
    expect(paused.status).toBe(200);
    expect(paused.body.enabled_docks).toEqual([]);

    const mePaused = await req(doctorACookie, 'GET', '/api/me', { clinicId: w.a.clinicId });
    expect(mePaused.status).toBe(200);
    expect(mePaused.body.clinicAccess).toMatchObject({
      kind: 'blocked',
      status: 'paused',
      reason: 'paused',
      notice_note: 'Paused for maintenance',
    });

    const docksPaused = await req(doctorACookie, 'GET', '/api/docks', { clinicId: w.a.clinicId });
    expect(docksPaused.status).toBe(200);
    expect(docksPaused.body.enabled).toEqual([]);

    const patientsPaused = await req(doctorACookie, 'GET', '/api/patients', {
      clinicId: w.a.clinicId,
    });
    expect(patientsPaused.status).toBe(402);
    expect(patientsPaused.body.code).toBe('CLINIC_ACCESS_STOPPED');

    // Owner DPDP export remains reachable even when paused (201, or 403 CODE_NEEDED if OTP isn't fresh; never 402).
    const exportPaused = await req(ownerACookie, 'POST', '/api/clinic-export', {
      clinicId: w.a.clinicId,
    });
    expect([201, 403]).toContain(exportPaused.status);
    expect(exportPaused.status).not.toBe(402);
    if (exportPaused.status === 403) {
      expect(exportPaused.body.code).toBe('CODE_NEEDED');
    }

    // Clinic B is completely unaffected.
    const patientsB = await req(doctorBCookie, 'GET', '/api/patients', { clinicId: w.b.clinicId });
    expect(patientsB.status).toBe(200);
    const docksB = await req(doctorBCookie, 'GET', '/api/docks', { clinicId: w.b.clinicId });
    expect(docksB.body.enabled).toContain('reception-queue');

    // 3. Past due with expired ends_at blocks access automatically.
    const expiredAt = new Date(Date.now() - 60_000).toISOString();
    const expired = await req(
      adminCookie,
      'PUT',
      `/api/admin/clinics/${w.a.clinicId}/subscription`,
      { body: { status: 'past_due', ends_at: expiredAt } },
    );
    expect(expired.status).toBe(200);
    expect(expired.body.enabled_docks).toEqual([]);

    const patientsExpired = await req(doctorACookie, 'GET', '/api/patients', {
      clinicId: w.a.clinicId,
    });
    expect(patientsExpired.status).toBe(402);
    expect(patientsExpired.body.clinicAccess.reason).toBe('past_due_expired');

    // 4. Cancel immediately blocks access.
    const cancelled = await req(
      adminCookie,
      'PUT',
      `/api/admin/clinics/${w.a.clinicId}/subscription`,
      { body: { status: 'cancelled' } },
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.enabled_docks).toEqual([]);

    const patientsCancelled = await req(doctorACookie, 'GET', '/api/patients', {
      clinicId: w.a.clinicId,
    });
    expect(patientsCancelled.status).toBe(402);
    expect(patientsCancelled.body.clinicAccess.reason).toBe('cancelled');

    // 5. Resume restores access and clears notice fields.
    const resumed = await req(
      adminCookie,
      'PUT',
      `/api/admin/clinics/${w.a.clinicId}/subscription`,
      { body: { status: 'active' } },
    );
    expect(resumed.status).toBe(200);
    expect(resumed.body.enabled_docks).toContain('reception-queue');
    expect(resumed.body.subscription.notice_sent_at).toBeNull();
    expect(resumed.body.subscription.notice_note).toBeNull();

    const patientsResumed = await req(doctorACookie, 'GET', '/api/patients', {
      clinicId: w.a.clinicId,
    });
    expect(patientsResumed.status).toBe(200);
  });
});
