import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestOtpInbox } from '@clinic-os/station/auth';
import { createMemoryRealtime, parseSseStream } from '@clinic-os/station/realtime';
import {
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import { createApp } from './index';
import { currentPeriodStart } from './admin/shared';

const s = openStack();
const inbox = new TestOtpInbox();
const realtime = createMemoryRealtime();
const ORIGIN = 'http://localhost:5174';
const app = createApp({
  databases: {
    controlUrl: CONTROL_APP_URL,
    defaultPatientUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    authUrl: CONTROL_AUTH_URL,
  },
  realtime,
  authEnv: {
    BETTER_AUTH_SECRET: 'test-only-secret-not-used-anywhere-else-0123456789',
    BETTER_AUTH_URL: 'http://localhost:8787',
    WEB_ORIGIN: ORIGIN,
    APP_ENV: 'test',
    AUTH_OTP_PROVIDER: 'test',
  },
  testInbox: inbox,
});

let w: World;

class Browser {
  private jar = new Map<string, string>();
  async call(
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) {
    const headers: Record<string, string> = { origin: ORIGIN, ...init.headers };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) headers.cookie = cookie;
    const res = await app.request(path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(';');
      const eq = pair?.indexOf('=') ?? -1;
      if (!pair || eq < 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!value || /max-age=0/i.test(sc)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
    return { status: res.status, body: text ? (JSON.parse(text) as Record<string, any>) : {} };
  }
  async rawFetch(path: string, signal?: AbortSignal) {
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    return app.fetch(
      new Request(`http://localhost${path}`, {
        headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}) },
        ...(signal ? { signal } : {}),
      }),
    );
  }
  async signIn(email: string) {
    const sent = await this.call('/api/auth/email-otp/send-verification-otp', {
      body: { email, type: 'sign-in' },
    });
    expect(sent.status).toBe(200);
    const code = inbox.take('email', email);
    expect(code?.otp).toMatch(/^\d{6}$/);
    return this.call('/api/auth/sign-in/email-otp', { body: { email, otp: code?.otp } });
  }
}

function base32Decode(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of input.replace(/=+$/, '').toUpperCase()) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw new Error('bad base32');
    bits += v.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

function totp(secretB32: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const h = createHmac('sha1', base32Decode(secretB32)).update(counter).digest();
  const off = (h[h.length - 1] ?? 0) & 0xf;
  const code = ((h.readUInt32BE(off) & 0x7fffffff) % 1_000_000).toString();
  return code.padStart(6, '0');
}

beforeAll(async () => {
  w = await buildWorld(s);
});

afterAll(async () => {
  await s.end();
});

describe('T-010: Super Admin API + Live Dock Switchboard + Scribe Gate', () => {
  const adminEmail = `super-${randomUUID()}@example.test`;
  const ownerEmail = `owner-${randomUUID()}@example.test`;
  const adminBrowser = new Browser();
  const clinicBrowser = new Browser();
  let onboardedClinicId = '';

  it('enforces TOTP 2FA on /api/admin/* and refuses non-admins', async () => {
    await clinicBrowser.signIn(ownerEmail);
    const onboard = await clinicBrowser.call('/api/onboarding/complete', {
      body: {
        clinic_name: 'Test Alpha Switchboard',
        city: 'Bengaluru',
        state: 'Karnataka',
        data_region: 'ap-mumbai-1',
        practice_type: 'solo',
        phone: '+919000012345',
        doctor: {
          full_name: 'Dr Test Owner',
          registration_number: 'TEST-99001',
          council: 'Test Medical Council',
          qualifications: ['MBBS'],
          specialty: null,
          signature_url: null,
        },
        letterhead: { mode: 'blank', paper_size: 'A4', top_margin_mm: 28, bottom_margin_mm: 24 },
      },
    });
    expect(onboard.status).toBe(201);
    onboardedClinicId = onboard.body.clinic.id;
    // Its price is set and its owner has agreed: agreement.db.test.ts.
    await s.control`UPDATE clinics_to_open SET opened_at = now() WHERE clinic_id = ${onboardedClinicId}`;

    // Non-admin is refused.
    expect((await clinicBrowser.call('/api/admin/overview')).status).toBe(403);

    // Promote adminEmail, require TOTP enrollment before admin routes pass.
    await adminBrowser.signIn(adminEmail);
    await s.control`UPDATE users SET is_super_admin = true WHERE email = ${adminEmail}`;
    const need2fa = await adminBrowser.call('/api/admin/overview');
    expect(need2fa.status).toBe(403);
    expect(need2fa.body.code).toBe('TWO_FACTOR_REQUIRED');

    const en = await adminBrowser.call('/api/auth/two-factor/enable', { body: {} });
    expect(en.status).toBe(200);
    const secret = new URL(String(en.body.totpURI)).searchParams.get('secret') ?? '';
    const ver = await adminBrowser.call('/api/auth/two-factor/verify-totp', {
      body: { code: totp(secret) },
    });
    expect(ver.status).toBe(200);

    const overview = await adminBrowser.call('/api/admin/overview');
    expect(overview.status).toBe(200);
    expect(overview.body.kpis.total_clinics).toBeGreaterThanOrEqual(2);
  });

  it('onboards a clinic, toggles docks live with SSE broadcast, and enforces scribe gate', async () => {
    await s.control`INSERT INTO docks (id, name, tier, description)
      VALUES ('hello-dock', 'Hello dock', 'mvp', 'Sample dock')
      ON CONFLICT (id) DO NOTHING`;

    const created = await adminBrowser.call('/api/admin/clinics', {
      body: {
        name: 'Test Admin Onboarded',
        city: 'Pune',
        owner_email: ownerEmail,
        starting_docks: ['hello-dock'],
      },
    });
    expect(created.status).toBe(201);
    expect(created.body.enabled_docks).toContain('hello-dock');

    // Subscribe to SSE as the clinic owner for onboardedClinicId, then toggle hello-dock ON.
    const ac = new AbortController();
    const sseRes = await clinicBrowser.rawFetch('/api/realtime/stream', ac.signal);
    expect(sseRes.status).toBe(200);
    const stream = parseSseStream(sseRes.body as ReadableStream<Uint8Array>, ac.signal);

    const toggleOn = await adminBrowser.call(
      `/api/admin/clinics/${onboardedClinicId}/docks/hello-dock`,
      { method: 'PUT', body: { enabled: true, source: 'override' } },
    );
    expect(toggleOn.status).toBe(200);
    expect(toggleOn.body.enabled_docks).toContain('hello-dock');

    const ev = await stream.next();
    ac.abort();
    expect(ev.value?.type).toBe('docks.updated');
    expect(ev.value?.payload).toMatchObject({
      dock_id: 'hello-dock',
      enabled: true,
    });

    const clinicDocks = await clinicBrowser.call('/api/docks');
    expect(clinicDocks.status).toBe(200);
    expect(clinicDocks.body.enabled).toContain('hello-dock');

    // Ambient Scribe gate stays blocked until a passing owner_clips eval exists.
    const blockedScribe = await adminBrowser.call(
      `/api/admin/clinics/${onboardedClinicId}/scribe`,
      { method: 'PUT', body: { live: true } },
    );
    expect(blockedScribe.status).toBe(409);
    expect(blockedScribe.body.code).toBe('SCRIBE_GATE_FAILED');

    // Insert passing eval run as super admin / migration owner, then enable scribe.
    await s.control`
      INSERT INTO scribe_eval_runs (
        clinic_id, dataset, provider, ai_mode, cases, tp, fp, fn,
        predicted_rows, hallucinated_rows, pipeline_version, report_sha256
      ) VALUES (
        ${onboardedClinicId}, 'owner_clips', 'vertex', 'vertex_mumbai',
        10, 24, 1, 1, 25, 0, 'v1.0.0', ${'b'.repeat(64)}
      )`;

    const detail = await adminBrowser.call(`/api/admin/clinics/${onboardedClinicId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.scribe.latest_eval.passes_gate).toBe(true);

    const liveScribe = await adminBrowser.call(`/api/admin/clinics/${onboardedClinicId}/scribe`, {
      method: 'PUT',
      body: { live: true },
    });
    expect(liveScribe.status).toBe(200);
    expect(liveScribe.body.scribe.live).toBe(true);
  });

  it('lists and resolves dock_requests and flips clinic_dock_overrides', async () => {
    await s.control`
      INSERT INTO dock_requests (clinic_id, dock_id, requested_by, note, status)
      VALUES (${w.a.clinicId}, 'hello-dock', ${w.a.ownerId}, 'Need hello dock', 'open')`;

    const list = await adminBrowser.call('/api/admin/requests?status=open');
    expect(list.status).toBe(200);
    const reqItem = list.body.requests.find(
      (r: { clinic_id: string; dock_id: string }) =>
        r.clinic_id === w.a.clinicId && r.dock_id === 'hello-dock',
    );
    expect(reqItem).toBeDefined();

    const resolved = await adminBrowser.call(`/api/admin/requests/${reqItem.id}/resolve`, {
      body: { decision: 'grant_trial', trial_days: 14 },
    });
    expect(resolved.status).toBe(200);
    expect(resolved.body.enabled_docks).toContain('hello-dock');
  });

  it('manages plans & dock catalog matrix with audit events and reads ai-ops + global drug master (T-039)', async () => {
    const planKey = `test_plan_${randomUUID().slice(0, 8)}`;
    const createdPlan = await adminBrowser.call('/api/admin/plans', {
      body: {
        key: planKey,
        name: 'Test Growth Plus',
        monthly_price_paise: 349900,
        active: true,
        dock_ids: ['hello-dock'],
      },
    });
    expect(createdPlan.status).toBe(201);
    expect(createdPlan.body.plan.monthly_price_paise).toBe(349900);
    expect(createdPlan.body.plan.dock_ids).toContain('hello-dock');
    const planId = createdPlan.body.plan.id as string;

    // Duplicate plan key returns 409.
    const dupPlan = await adminBrowser.call('/api/admin/plans', {
      body: {
        key: planKey,
        name: 'Duplicate',
        monthly_price_paise: 199900,
      },
    });
    expect(dupPlan.status).toBe(409);

    // Disable dock in plan and confirm audit row exists.
    const offRes = await adminBrowser.call(`/api/admin/plans/${planId}/docks/hello-dock`, {
      method: 'PUT',
      body: { enabled: false },
    });
    expect(offRes.status).toBe(200);
    expect(offRes.body.dock_ids).not.toContain('hello-dock');

    const onRes = await adminBrowser.call(`/api/admin/plans/${planId}/docks/hello-dock`, {
      method: 'PUT',
      body: { enabled: true },
    });
    expect(onRes.status).toBe(200);
    expect(onRes.body.dock_ids).toContain('hello-dock');

    const auditRows = await s.control`
      SELECT action, target FROM platform_audit_events
      WHERE target IN (${`plan:${planKey}`}, ${`plan:${planId}:hello-dock`})
    `;
    expect(auditRows.some((r) => r.action === 'plan.created')).toBe(true);
    expect(auditRows.some((r) => r.action === 'plan.dock_updated')).toBe(true);

    const catalog = await adminBrowser.call('/api/admin/catalog');
    expect(catalog.status).toBe(200);
    expect(catalog.body.plans.some((p: { id: string }) => p.id === planId)).toBe(true);
    expect(catalog.body.docks.some((d: { id: string }) => d.id === 'hello-dock')).toBe(true);

    // AI Ops returns metrics only (no transcripts/recorded_by/report_sha256).
    const aiOps = await adminBrowser.call('/api/admin/system/ai-ops');
    expect(aiOps.status).toBe(200);
    expect(aiOps.body.summary.total_runs).toBeGreaterThanOrEqual(1);
    expect(aiOps.body.runs[0]).not.toHaveProperty('report_sha256');
    expect(aiOps.body.runs[0]).not.toHaveProperty('recorded_by');

    // Drug master returns global rows only (zero clinic custom rows / PHI).
    const drugs = await adminBrowser.call('/api/admin/system/drugs?page=1&pageSize=10');
    expect(drugs.status).toBe(200);
    expect(drugs.body.stats).toBeDefined();
    expect(Array.isArray(drugs.body.items)).toBe(true);
  });

  it('computes overview AI cost without inflating audio_chunks and counts paid Google voice clinics', async () => {
    const periodStart = currentPeriodStart();
    const [freshGoogle] = await s.control<{ id: string }[]>`
      INSERT INTO clinics (name, slug, data_region)
      VALUES ('Test Google Cost Check', ${`test-google-${randomUUID().slice(0, 8)}`}, 'ap-mumbai-1')
      RETURNING id`;
    const [freshIndia] = await s.control<{ id: string }[]>`
      INSERT INTO clinics (name, slug, data_region)
      VALUES ('Test India Cost Check', ${`test-india-${randomUUID().slice(0, 8)}`}, 'ap-mumbai-1')
      RETURNING id`;
    const googleClinic = freshGoogle?.id ?? onboardedClinicId;
    const indiaClinic = freshIndia?.id ?? w.a.clinicId;

    const beforeOverview = await adminBrowser.call('/api/admin/overview');
    expect(beforeOverview.status).toBe(200);
    const beforeCogs = Number(beforeOverview.body.kpis.monthly_cogs_paise);
    const beforeLive = Number(beforeOverview.body.kpis.scribe_live_clinics);

    await s.control`
      INSERT INTO usage_meters (clinic_id, dock_id, meter_key, period_start, used)
      VALUES
        (${googleClinic}, 'ambient-scribe', 'audio_chunks', ${periodStart}, 5),
        (${googleClinic}, 'ambient-scribe', 'consults', ${periodStart}, 2),
        (${indiaClinic}, 'ambient-scribe', 'audio_chunks', ${periodStart}, 10),
        (${indiaClinic}, 'ambient-scribe', 'consults', ${periodStart}, 3)
      ON CONFLICT (clinic_id, dock_id, meter_key, period_start) DO UPDATE SET used = EXCLUDED.used`;

    await s.control`
      INSERT INTO google_scribe_calls (clinic_id, model_id, seconds, cost_paise, settled_at)
      VALUES (${googleClinic}, 'gemini-3.8-flash', 45, 135, now())`;

    await s.control`
      INSERT INTO scribe_eval_runs (
        clinic_id, dataset, provider, ai_mode, model_id, reading,
        cases, tp, fp, fn, predicted_rows, hallucinated_rows,
        pipeline_version, report_sha256
      )
      VALUES (
        ${googleClinic}, 'owner_clips', 'vertex', 'vertex_global', 'gemini-3.8-flash', 'one_step',
        20, 20, 0, 0, 20, 0,
        'v1.1.2-test', ${'a'.repeat(64)}
      )`;

    await s.control`
      INSERT INTO clinic_google_scribe (clinic_id, enabled, model_id, monthly_limit_inr, agreement_in_use, consent_in_use, memory_copy_off)
      VALUES (${googleClinic}, true, 'gemini-3.8-flash', 1000, true, true, true)
      ON CONFLICT (clinic_id) DO UPDATE SET enabled = true`;

    const overview = await adminBrowser.call('/api/admin/overview');
    expect(overview.status).toBe(200);
    // googleClinic uses actual google_scribe_calls (135 paise), NOT 7*120=840.
    // indiaClinic counts only consults (3*120=360 paise), NOT audio_chunks.
    expect(Number(overview.body.kpis.monthly_cogs_paise) - beforeCogs).toBe(135 + 3 * 120);
    expect(Number(overview.body.kpis.scribe_live_clinics) - beforeLive).toBe(1);
  });
});
