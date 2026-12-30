import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';

/*
 * T-015: postgres.js over Workers TCP sockets keeps the RLS contract (D-012, D-014).
 * Starts the test-only probe Worker (test/probe) in workerd via `wrangler dev`, pointed at the
 * throwaway test databases as clinic_app, and checks withClinic inside the Worker. T-018: the
 * Worker gets the control plane + the shared patient DB; clinic B lives on its own (BYO) patient
 * DB, reached only through its encrypted URL, decrypted inside workerd.
 */
const apiDir = fileURLToPath(new URL('..', import.meta.url));
const PORT = 8799;
const base = `http://127.0.0.1:${PORT}`;
const s = openStack();
let w: World;
let worker: ChildProcess | undefined;
let workerLog = '';

async function waitForWorker(timeoutMs: number): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (worker?.exitCode !== null && worker?.exitCode !== undefined) break;
    try {
      const res = await fetch(`${base}/ping`);
      if (res.status > 0) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`probe Worker did not start:\n${workerLog.slice(-2000)}`);
}

beforeAll(async () => {
  w = await buildWorld(s, { b: 'byo' });
  worker = spawn(
    'pnpm',
    [
      'exec',
      'wrangler',
      'dev',
      '-c',
      'test/probe/wrangler.jsonc',
      '--ip',
      '127.0.0.1',
      '--port',
      String(PORT),
      '--var',
      `CONTROL_DATABASE_URL:${CONTROL_APP_URL}`,
      '--var',
      `DEFAULT_PATIENT_DATABASE_URL:${PATIENT_APP_URL}`,
      '--var',
      `CLINIC_DB_ENCRYPTION_KEY:${DEV_CLINIC_DB_ENCRYPTION_KEY}`,
      '--var',
      `AUTH_DATABASE_URL:${CONTROL_AUTH_URL}`,
      '--var',
      'BETTER_AUTH_SECRET:test-only-secret-not-used-anywhere-else-0123456789',
      '--var',
      `BETTER_AUTH_URL:${base}`,
      '--var',
      'APP_ENV:test',
      '--var',
      'AUTH_OTP_PROVIDER:test',
    ],
    {
      cwd: apiDir,
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const collect = (b: Buffer): void => {
    workerLog += b.toString();
  };
  worker.stdout?.on('data', collect);
  worker.stderr?.on('data', collect);
  await waitForWorker(90_000);
}, 120_000);

afterAll(async () => {
  worker?.kill('SIGTERM');
  await s.end();
});

interface ProbeResult {
  ownClinicIds: string[];
  ownCount: number;
  foreignCount: number;
  otherClinicCount: number;
  routerRefusal: string;
  database: string | null;
  afterCount: number;
  clinicSettingAfter: string | null;
  role: string | null;
  runtime: string;
  error?: string;
}

async function probe(params: Record<string, string>): Promise<ProbeResult> {
  const res = await fetch(`${base}/probe?${new URLSearchParams(params).toString()}`);
  const body = (await res.json()) as ProbeResult;
  if (res.status !== 200) throw new Error(`probe failed: ${body.error ?? res.status}`);
  return body;
}

describe('apps/api on workerd: withClinic over postgres.js TCP sockets', () => {
  it('runs inside workerd as clinic_app, and RLS scopes rows to the current clinic', async () => {
    const r = await probe({
      user: w.a.doctorId,
      clinic: w.a.clinicId,
      otherClinic: w.b.clinicId,
      foreignPatient: w.b.patientId,
    });
    expect(r.runtime).toBe('Cloudflare-Workers');
    expect(r.role).toBe('clinic_app');
    expect(r.ownCount).toBeGreaterThan(0);
    expect(r.ownClinicIds).toEqual([w.a.clinicId]);
    expect(r.database).toBe('clinic_os_test_patient');
    expect(r.foreignCount).toBe(0);
    // Not a member of clinic b: nothing, rather than b's rows; the router refuses up front.
    expect(r.otherClinicCount).toBe(0);
    expect(r.routerRefusal).toBe('not_a_member');
    // SET LOCAL died with each transaction on the same connection.
    expect(r.afterCount).toBe(0);
    expect(r.clinicSettingAfter ?? '').toBe('');
  });

  it('the other clinic (own BYO patient DB) sees only its own rows through the same Worker', async () => {
    const r = await probe({
      user: w.b.doctorId,
      clinic: w.b.clinicId,
      otherClinic: w.a.clinicId,
      foreignPatient: w.a.patientId,
    });
    expect(r.ownClinicIds).toEqual([w.b.clinicId]);
    expect(r.database).toBe('clinic_os_test_byo');
    expect(r.foreignCount).toBe(0);
    expect(r.otherClinicCount).toBe(0);
  });

  it('the real API app on workerd: dock routes use a per-request clinic_app connection', async () => {
    const as = (userId: string, clinicId: string) => ({
      headers: { 'x-test-user': userId, 'x-test-clinic': clinicId },
    });
    const listA = await fetch(`${base}/app/api/docks`, as(w.a.ownerId, w.a.clinicId));
    expect(listA.status).toBe(200);
    expect(((await listA.json()) as { enabled: string[] }).enabled).not.toContain('hello-dock');
    expect(
      (await fetch(`${base}/app/api/d/hello-dock`, as(w.a.ownerId, w.a.clinicId))).status,
    ).toBe(403);
    await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                    VALUES (${w.a.clinicId}, 'hello-dock', true, 'override')`;
    // No refreshMirror here on purpose: the request's freshness check must pick up the change.
    const listOn = await fetch(`${base}/app/api/docks`, as(w.a.ownerId, w.a.clinicId));
    expect(((await listOn.json()) as { enabled: string[] }).enabled).toContain('hello-dock');
    expect(
      (await fetch(`${base}/app/api/d/hello-dock`, as(w.a.ownerId, w.a.clinicId))).status,
    ).toBe(200);
    // The dock's own table is readable through the router (patient DB mirror is now fresh).
    const items = await fetch(`${base}/app/api/d/hello-dock/items`, as(w.a.ownerId, w.a.clinicId));
    expect(items.status).toBe(200);
    // Clinic B is still locked out, and a forged context (not a member of A) gets nothing.
    expect(
      (await fetch(`${base}/app/api/d/hello-dock`, as(w.b.ownerId, w.b.clinicId))).status,
    ).toBe(403);
    expect(
      (await fetch(`${base}/app/api/d/hello-dock`, as(w.b.ownerId, w.a.clinicId))).status,
    ).toBe(403);
    // Many requests in a row: connections are opened and closed per request (no pool to exhaust).
    const statuses = await Promise.all(
      Array.from({ length: 12 }, () =>
        fetch(`${base}/app/api/docks`, as(w.a.ownerId, w.a.clinicId)).then((r) => r.status),
      ),
    );
    expect(statuses.every((s) => s === 200)).toBe(true);
  });

  it('rejects non-uuid context before touching the database', async () => {
    await expect(
      probe({
        user: 'x',
        clinic: w.a.clinicId,
        otherClinic: w.b.clinicId,
        foreignPatient: w.b.patientId,
      }),
    ).rejects.toThrow(/userId must be a uuid/);
  });
});

describe('T-009 on workerd: Better Auth email OTP, onboarding and the session middleware', () => {
  const jar = new Map<string, string>();
  async function call(path: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { origin: 'http://localhost:5173', ...headers };
    if (body !== undefined) h['content-type'] = 'application/json';
    if (jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(`${base}/real${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: h,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const sc of res.headers.getSetCookie()) {
      const pair = sc.split(';')[0] ?? '';
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, any> };
  }

  it('signs up with email OTP, onboards, and lands on an empty reception, all inside workerd', async () => {
    const email = `wk-${Date.now()}@example.test`;
    expect((await call('/api/me')).status).toBe(401);
    const sent = await call('/api/auth/email-otp/send-verification-otp', {
      email,
      type: 'sign-in',
    });
    expect(sent.status).toBe(200);
    const code = await call(`/api/auth/test-otp?recipient=${encodeURIComponent(email)}`);
    expect(code.status).toBe(200);
    const signIn = await call('/api/auth/sign-in/email-otp', { email, otp: code.body.otp });
    expect(signIn.status).toBe(200);
    const me = await call('/api/me');
    expect(me.status).toBe(200);
    expect(me.body.memberships).toEqual([]);
    const done = await call('/api/onboarding/complete', {
      clinic_name: 'Test Worker Clinic',
      data_region: 'ap-mumbai-1',
      letterhead: { mode: 'blank', paper_size: 'A4', top_margin_mm: 28, bottom_margin_mm: 24 },
    });
    expect(done.status).toBe(201);
    // Closed until its price is set and its owner has agreed (T-185): agreement.db.test.ts.
    expect((await call('/api/clinic/bootstrap')).status).toBe(402);
    await s.control`UPDATE clinics_to_open SET opened_at = now()
      WHERE clinic_id = ${done.body.clinic.id}`;
    const boot = await call('/api/clinic/bootstrap');
    expect(boot.status).toBe(200);
    expect(boot.body).toMatchObject({ role: 'owner', queueCount: 0 });
    const docksList = await call('/api/docks');
    expect(docksList.status).toBe(200);
    // Nothing about the user was logged by the Worker.
    expect(workerLog).not.toContain(email);
    expect(workerLog).not.toContain(String(code.body.otp));
  });
});
