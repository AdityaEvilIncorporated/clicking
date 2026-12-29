import { createHmac, randomUUID } from 'node:crypto';
import {
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import { TestOtpInbox } from '@clinic-os/station/auth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './index';

/*
 * T-161: public Contact Us form, clinic staff Report a Problem form (all 5 roles, including while
 * paused), and Admin Support & Enquiries inbox with RLS and audit trail.
 */

const s = openStack();
const inbox = new TestOtpInbox();
const ORIGIN = 'http://localhost:5173';
const app = createApp({
  databases: {
    controlUrl: CONTROL_APP_URL,
    defaultPatientUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
    authUrl: CONTROL_AUTH_URL,
  },
  authEnv: {
    BETTER_AUTH_SECRET: 'test-only-secret-not-used-anywhere-else-0123456789',
    BETTER_AUTH_URL: 'http://localhost:8787',
    WEB_ORIGIN: ORIGIN,
    APP_ENV: 'test',
    AUTH_OTP_PROVIDER: 'test',
  },
  testInbox: inbox,
});

function totp(secret: string): string {
  const bits = [...secret.replace(/=+$/, '')]
    .map((ch) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(ch).toString(2).padStart(5, '0'))
    .join('');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hash = createHmac('sha1', key).update(counter).digest();
  const at = (hash.at(-1) ?? 0) & 0xf;
  return String((hash.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

class Browser {
  private jar = new Map<string, string>();
  constructor(readonly email: string) {}

  async call(method: string, path: string, body?: unknown) {
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await app.request(path, {
      method,
      headers: {
        origin: ORIGIN,
        ...(cookie ? { cookie } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(';')[0] ?? '';
      const eq = pair.indexOf('=');
      const [name, value] = [pair.slice(0, eq).trim(), pair.slice(eq + 1).trim()];
      if (!value || /max-age=0/i.test(line)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    const text = await res.text();
    const json = res.headers.get('content-type')?.includes('json') && text;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
    return { status: res.status, body: (json ? JSON.parse(text) : {}) as Record<string, any> };
  }

  async signIn(withTotp = false) {
    await this.call('POST', '/api/auth/email-otp/send-verification-otp', {
      email: this.email,
      type: 'sign-in',
    });
    const otp = inbox.take('email', this.email)?.otp;
    const res = await this.call('POST', '/api/auth/sign-in/email-otp', { email: this.email, otp });
    expect(res.status).toBe(200);
    if (withTotp) {
      const enabled = await this.call('POST', '/api/auth/two-factor/enable', {});
      const secret = new URL(String(enabled.body.totpURI)).searchParams.get('secret') ?? '';
      const verified = await this.call('POST', '/api/auth/two-factor/verify-totp', {
        code: totp(secret),
      });
      expect(verified.status).toBe(200);
    }
  }
}

async function makeAdmin(level: 'super_admin' | 'support' | 'editor'): Promise<Browser> {
  const id = randomUUID();
  const email = `t161-${level}-${id}@example.test`;
  await s.control`INSERT INTO users (id, email, email_verified, full_name, is_super_admin)
    VALUES (${id}, ${email}, true, 'Test Admin', ${level === 'super_admin'})`;
  if (level !== 'super_admin') {
    await s.control`INSERT INTO admin_staff (user_id, level) VALUES (${id}, ${level})`;
  }
  const b = new Browser(email);
  await b.signIn(true);
  return b;
}

async function addStaff(
  clinicId: string,
  role: 'receptionist' | 'nurse' | 'lab',
): Promise<Browser> {
  const id = randomUUID();
  const email = `t161-${role}-${id}@example.test`;
  await s.control`INSERT INTO users (id, email, full_name) VALUES (${id}, ${email}, 'Test Staff')`;
  await s.control`INSERT INTO clinic_memberships (clinic_id, user_id, role)
    VALUES (${clinicId}, ${id}, ${role})`;
  const b = new Browser(email);
  await b.signIn();
  return b;
}

let w: World;
let superAdmin: Browser;
let supportAdmin: Browser;
let editorAdmin: Browser;
let ownerA: Browser;
let doctorA: Browser;
let receptionistA: Browser;
let nurseA: Browser;
let labA: Browser;

beforeAll(async () => {
  w = await buildWorld(s);
  superAdmin = await makeAdmin('super_admin');
  supportAdmin = await makeAdmin('support');
  editorAdmin = await makeAdmin('editor');
  ownerA = new Browser(`owner-${w.a.ownerId}@example.test`);
  doctorA = new Browser(`doctor-${w.a.doctorId}@example.test`);
  await ownerA.signIn();
  await doctorA.signIn();
  receptionistA = await addStaff(w.a.clinicId, 'receptionist');
  nurseA = await addStaff(w.a.clinicId, 'nurse');
  labA = await addStaff(w.a.clinicId, 'lab');
});

afterAll(async () => {
  await s.end();
});

describe('Contact Us and Report a Problem', () => {
  it('accepts valid public contact enquiries, ignores honeypot spam, and rejects missing contact info', async () => {
    const anon = new Browser('anon@example.test');
    const missingContact = await anon.call('POST', '/api/public/contact', {
      name: 'Visitor One',
      category: 'demo',
      message: 'Please call me.',
    });
    expect(missingContact.status).toBe(400);
    expect(missingContact.body.code).toBe('contact_required');

    const spam = await anon.call('POST', '/api/public/contact', {
      name: 'Spam Bot',
      email: 'bot@example.test',
      category: 'demo',
      message: 'Buy now',
      website: 'https://spam.example.test',
    });
    expect(spam.status).toBe(201);
    expect(spam.body.id).toBeNull();

    const ok = await anon.call('POST', '/api/public/contact', {
      name: 'Dr. Test Visitor',
      clinic_name: 'Sample Care Clinic',
      phone: '+919000000099',
      email: 'visitor@example.test',
      category: 'pricing',
      message: 'We have two doctors and want pricing details.',
    });
    expect(ok.status).toBe(201);
    expect(typeof ok.body.id).toBe('string');

    // Verify stored with default subject for pricing enquiry.
    const list = await supportAdmin.call('GET', '/api/admin/support?kind=contact&status=active');
    expect(list.status).toBe(200);
    const created = list.body.items.find((i: { id: string }) => i.id === ok.body.id);
    expect(created).toMatchObject({
      kind: 'contact',
      status: 'open',
      category: 'pricing',
      subject: 'Pricing enquiry',
      clinic_name: 'Sample Care Clinic',
      contact_number: '+919000000099',
    });
    expect(
      list.body.items.some((i: { reporter_name: string }) => i.reporter_name === 'Spam Bot'),
    ).toBe(false);
  });

  it('lets all 5 clinic roles file problem reports, including while the clinic is paused', async () => {
    const roles: Array<[string, Browser]> = [
      ['owner', ownerA],
      ['doctor', doctorA],
      ['receptionist', receptionistA],
      ['nurse', nurseA],
      ['lab', labA],
    ];

    const createdIds: string[] = [];
    for (const [role, browser] of roles) {
      const res = await browser.call('POST', '/api/support/reports', {
        category: role === 'lab' ? 'lab' : 'bug',
        subject: `Issue from ${role}`,
        message: 'Clicking save did nothing.',
        page_path: `/appointments?secret=ignore-me#${role}`,
      });
      expect(res.status, role).toBe(201);
      expect(typeof res.body.id).toBe('string');
      createdIds.push(res.body.id);
    }

    // Pause clinic A and confirm staff can still file a report.
    await s.control`UPDATE clinic_subscriptions SET status = 'paused' WHERE clinic_id = ${w.a.clinicId}`;
    try {
      const pausedRes = await receptionistA.call('POST', '/api/support/reports', {
        category: 'other',
        subject: 'Account paused question',
        message: 'Need help resuming our clinic.',
        page_path: '/reception',
      });
      expect(pausedRes.status).toBe(201);
      createdIds.push(pausedRes.body.id);
    } finally {
      await s.control`UPDATE clinic_subscriptions SET status = 'active' WHERE clinic_id = ${w.a.clinicId}`;
    }

    const list = await superAdmin.call('GET', '/api/admin/support?kind=problem&status=active');
    expect(list.status).toBe(200);
    for (const id of createdIds) {
      const item = list.body.items.find((i: { id: string }) => i.id === id);
      expect(item).toBeTruthy();
      expect(item.clinic_id).toBe(w.a.clinicId);
      // Query strings / hashes are stripped so no sensitive params are stored.
      expect(item.page_path).not.toContain('?');
      expect(item.page_path).not.toContain('#');
    }
  });

  it('enforces admin levels and writes non-PII audit rows on triage updates', async () => {
    expect((await editorAdmin.call('GET', '/api/admin/support')).status).toBe(403);
    expect((await ownerA.call('GET', '/api/admin/support')).status).toBe(403);

    const reportRes = await doctorA.call('POST', '/api/support/reports', {
      category: 'billing_print',
      subject: 'Bill margin clipped',
      message: 'Top margin slightly cut off on thermal paper.',
      page_path: '/billing',
    });
    expect(reportRes.status).toBe(201);
    const id = String(reportRes.body.id);

    const patchRes = await supportAdmin.call('PATCH', `/api/admin/support/${id}`, {
      status: 'resolved',
      admin_note: 'Fixed in print styles',
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.item.status).toBe('resolved');
    expect(patchRes.body.item.admin_note).toBe('Fixed in print styles');
    expect(patchRes.body.item.resolved_at).toBeTruthy();

    const [audit] = await s.control<
      { action: string; target: string; metadata: Record<string, unknown> }[]
    >`
      SELECT action, target, metadata
        FROM platform_audit_events
       WHERE target = ${`support:${id}`}
       ORDER BY created_at DESC LIMIT 1`;
    expect(audit?.action).toBe('support.updated');
    expect(audit?.metadata).toMatchObject({
      kind: 'problem',
      category: 'billing_print',
      before: { status: 'open', has_note: false },
      after: { status: 'resolved', has_note: true },
    });
    expect(JSON.stringify(audit)).not.toContain('Fixed in print styles');
  });

  it('stores urgency, error_ref, and reception category, filters urgent in admin, and serves caller my-reports with RLS isolation', async () => {
    const urgentRes = await receptionistA.call('POST', '/api/support/reports', {
      category: 'reception',
      urgency: 'urgent',
      error_ref: 'ERR-TEST-99',
      subject: 'Queue screen stopped',
      message: 'Patients cannot be checked in.',
      page_path: '/reception-queue',
    });
    expect(urgentRes.status).toBe(201);
    expect(urgentRes.body.urgency).toBe('urgent');
    expect(urgentRes.body.error_ref).toBe('ERR-TEST-99');

    const urgentList = await supportAdmin.call('GET', '/api/admin/support?urgency=urgent');
    expect(urgentList.status).toBe(200);
    expect(urgentList.body.counts.open_urgent).toBeGreaterThanOrEqual(1);
    expect(
      urgentList.body.items.some(
        (i: { id: string; urgency: string; error_ref: string | null }) =>
          i.id === urgentRes.body.id && i.urgency === 'urgent' && i.error_ref === 'ERR-TEST-99',
      ),
    ).toBe(true);

    // Caller sees their own report; another staff member does not.
    const mine = await receptionistA.call('GET', '/api/support/my-reports');
    expect(mine.status).toBe(200);
    expect(
      mine.body.items.some(
        (i: { id: string; urgency: string; error_ref: string | null }) =>
          i.id === urgentRes.body.id && i.urgency === 'urgent' && i.error_ref === 'ERR-TEST-99',
      ),
    ).toBe(true);

    const otherMine = await doctorA.call('GET', '/api/support/my-reports');
    expect(otherMine.status).toBe(200);
    expect(otherMine.body.items.some((i: { id: string }) => i.id === urgentRes.body.id)).toBe(
      false,
    );

    // Paused clinic can still read my-reports.
    await s.control`UPDATE clinic_subscriptions SET status = 'paused' WHERE clinic_id = ${w.a.clinicId}`;
    try {
      const pausedMine = await labA.call('GET', '/api/support/my-reports');
      expect(pausedMine.status).toBe(200);
    } finally {
      await s.control`UPDATE clinic_subscriptions SET status = 'active' WHERE clinic_id = ${w.a.clinicId}`;
    }
  });
});
