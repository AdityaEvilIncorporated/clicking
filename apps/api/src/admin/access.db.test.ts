import { createHmac, randomUUID } from 'node:crypto';
import {
  asRole,
  attempt,
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type World,
} from '@clinic-os/db/testing';
import { readChecksOff } from '@clinic-os/schemas';
import { TestOtpInbox, type AdminLevel } from '@clinic-os/station/auth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../index';

/*
 * T-070: three admin levels, admin people, the shared history record and the safety page, through
 * the real sign-in and the real databases. ROUTES below names every admin route once. A new admin
 * route that is not in it fails the first test; one that changes data must write a history row.
 */

const s = openStack();
const inbox = new TestOtpInbox();
const ORIGIN = 'http://localhost:5174';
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

interface Reply {
  status: number;
  text: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
  body: Record<string, any>;
}

class Browser {
  private jar = new Map<string, string>();
  constructor(readonly email: string) {}

  async call(method: string, path: string, body?: unknown): Promise<Reply> {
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
    return { status: res.status, text, body: json ? (JSON.parse(text) as Reply['body']) : {} };
  }

  async signIn(): Promise<Reply> {
    const type = { email: this.email, type: 'sign-in' };
    await this.call('POST', '/api/auth/email-otp/send-verification-otp', type);
    const otp = inbox.take('email', this.email)?.otp;
    return this.call('POST', '/api/auth/sign-in/email-otp', { email: this.email, otp });
  }

  async enrolAuthenticator(): Promise<void> {
    const enabled = await this.call('POST', '/api/auth/two-factor/enable', {});
    const secret = new URL(String(enabled.body.totpURI)).searchParams.get('secret') ?? '';
    const code = totp(secret);
    const verified = await this.call('POST', '/api/auth/two-factor/verify-totp', { code });
    expect(verified.status).toBe(200);
  }
}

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

interface Person {
  id: string;
  browser: Browser;
}

/** A user row, with an admin level or none. Not signed in. */
async function makePerson(level: AdminLevel | null, verified = true): Promise<Person> {
  const id = randomUUID();
  const email = `t070-${id}@example.test`;
  await s.control`INSERT INTO users (id, email, email_verified, full_name, is_super_admin)
    VALUES (${id}, ${email}, ${verified}, 'Test Person', ${level === 'super_admin'})`;
  if (level && level !== 'super_admin') {
    await s.control`INSERT INTO admin_staff (user_id, level) VALUES (${id}, ${level})`;
  }
  return { id, browser: new Browser(email) };
}

async function signedIn(level: AdminLevel | null): Promise<Person> {
  const person = await makePerson(level);
  expect((await person.browser.signIn()).status).toBe(200);
  await person.browser.enrolAuthenticator();
  return person;
}

const sessionsOf = async (id: string) =>
  (await s.control`SELECT id FROM sessions WHERE user_id = ${id}`).length;

const auditCount = async () =>
  Number((await s.control`SELECT count(*) AS n FROM platform_audit_events`)[0]?.n);

const lastAudit = async () =>
  (
    await s.control<
      { actor_user_id: string; action: string; target: string; metadata: Record<string, unknown> }[]
    >`SELECT actor_user_id, action, target, metadata FROM platform_audit_events
        ORDER BY created_at DESC, id DESC LIMIT 1`
  )[0];

/** A fingerprint of every control table a change could touch. */
async function snapshot(): Promise<string> {
  const tables = await s.control<{ name: string }[]>`
    SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'platform_audit_events'
     ORDER BY 1`;
  const prints: string[] = [];
  for (const { name } of tables) {
    const [row] = await s.control.unsafe<{ print: string | null }[]>(
      `SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) AS print FROM public."${name}" t`,
    );
    prints.push(`${name}:${row?.print ?? ''}`);
  }
  return prints.join('\n');
}

async function withBrokenHistory(fn: () => Promise<void>): Promise<void> {
  await s.control.unsafe(`
    CREATE FUNCTION public.t070_break() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'history is broken'; END $$;
    CREATE TRIGGER t070_break BEFORE INSERT ON platform_audit_events
      FOR EACH ROW EXECUTE FUNCTION public.t070_break()`);
  try {
    await fn();
  } finally {
    await s.control.unsafe('DROP FUNCTION public.t070_break() CASCADE');
  }
}

let w: World;
let boss: Person;
let editor: Person;
let support: Person;

beforeAll(async () => {
  w = await buildWorld(s);
  await keepMedicines();
  [boss, editor, support] = [
    await signedIn('super_admin'),
    await signedIn('editor'),
    await signedIn('support'),
  ];
});

afterAll(async () => {
  // The practice payment company would keep other files out of real mode.
  await s.control`DELETE FROM provider_configs WHERE kind = 'payments'`;
  await restoreMedicines();
  await s.end();
});

// ───────────── Every admin route, once ─────────────

interface Attempt {
  path: string;
  body?: unknown;
  /** Who does it. Default: the Super Admin. */
  by?: Person;
}
interface RouteCase {
  /** Levels that may use it. */
  levels: readonly AdminLevel[];
  /** Routes that change something: makes what is needed and returns the request. */
  change?: () => Promise<Attempt>;
  /** A change that only records that it happened. */
  recordOnly?: boolean;
}

const SUPER = ['super_admin'] as const;
const WITH_SUPPORT = ['super_admin', 'support'] as const;
const WITH_EDITOR = ['super_admin', 'editor'] as const;
const ALL = ['super_admin', 'editor', 'support'] as const;

const openRequest = async () =>
  (
    await s.control<{ id: string }[]>`
      INSERT INTO dock_requests (clinic_id, dock_id, requested_by)
      VALUES (${w.a.clinicId}, 'tv-board', ${w.a.ownerId})
      ON CONFLICT DO NOTHING RETURNING id`
  )[0]?.id ??
  (
    await s.control<{ id: string }[]>`
      SELECT id FROM dock_requests WHERE clinic_id = ${w.a.clinicId} AND status = 'open'`
  )[0]?.id ??
  '';

const pendingInvite = async (email = `t070-${randomUUID()}@example.test`, level = 'support') => {
  const id = randomUUID();
  await s.control`INSERT INTO admin_invites (id, email, level, invited_by)
    VALUES (${id}, ${email}, ${level}, ${boss.id})`;
  return { id, email };
};

/** A draft headline, and the revision that publishes it. */
const contentDraft = async () => {
  const revision = randomUUID();
  await s.control`INSERT INTO content_drafts (key, lang, value, revision)
    VALUES ('home.headline', 'en', '{"text": "Made-up headline"}'::jsonb, ${revision})
    ON CONFLICT (key, lang) DO UPDATE SET revision = EXCLUDED.revision`;
  return revision;
};

// ───────────── Medicine lists (T-057) ─────────────

const LISTS = '/api/admin/system/drugs/lists';
/** One made-up brand, as the admin page sends it. */
const listRow = (n = 1, salt = 'tfakesalt') => ({
  brand_name: `Tfakebrand ${n}`,
  product_name: null,
  cdci_code: `t057-${n}`,
  generic_salt: salt,
  strength: '5 mg',
  dosage_form: 'oral tablet',
  manufacturer: 'Test Labs',
  ingredients: [{ salt, strength_mg: 5 }],
});
const startedList = async () => {
  const body = { release: '2026-12-15', brand_count: 1, left_out_count: 0 };
  return String((await boss.browser.call('POST', LISTS, body)).body.id);
};
const filledList = async () => {
  const id = await startedList();
  await boss.browser.call('POST', `${LISTS}/${id}/rows`, { rows: [listRow()] });
  return id;
};
const readyList = async () => {
  const id = await filledList();
  await boss.browser.call('POST', `${LISTS}/${id}/ready`);
  return id;
};
const liveList = async () =>
  (await s.patient<{ id: string }[]>`SELECT id FROM drug_lists WHERE status = 'active'`)[0]?.id ??
  null;
const signature = (salt = 'tfakesalt') => ({
  pharmacist_name: 'Test Pharmacist',
  pharmacist_reg_no: 'TEST-0001',
  signed_on: '2026-12-20',
  rows: [
    {
      salt,
      schedule: 'H',
      schedule_source: 'Test source',
      allergy_groups: ['tfakegroup'],
      allergy_words: ['tfakeword'],
      allergy_source: 'Test source',
      dose_reviewed: true,
      max_daily_mg: 10,
      dose_source: 'Test source',
      same_as: null,
      same_as_source: null,
      same_strength: null,
    },
  ],
});

/** Making a list live replaces every shared brand, and other test files need theirs back. */
const keepMedicines = async () => {
  await s.patient.unsafe(`
    CREATE SCHEMA t057;
    CREATE TABLE t057.drugs AS TABLE drugs_master;
    CREATE TABLE t057.salts AS TABLE salts;
    CREATE TABLE t057.groups AS TABLE allergy_groups`);
};
const restoreMedicines = async () => {
  await s.patient.unsafe(`
    DELETE FROM drug_lists;
    DELETE FROM drugs_master d WHERE NOT EXISTS (SELECT 1 FROM t057.drugs k WHERE k.id = d.id);
    UPDATE drugs_master d
       SET listed = k.listed, brand_name = k.brand_name, schedule = k.schedule, drug_classes = k.drug_classes
      FROM t057.drugs k WHERE k.id = d.id;
    UPDATE salts s SET source = k.source, drug_classes = k.drug_classes, max_daily_mg = k.max_daily_mg
      FROM t057.salts k WHERE k.name = s.name;
    DELETE FROM allergy_groups;
    INSERT INTO allergy_groups SELECT * FROM t057.groups;
    DROP SCHEMA t057 CASCADE`);
};

const testPlan = async () => {
  const id = randomUUID();
  await s.control`INSERT INTO plans (id, key, name, monthly_price_paise)
    VALUES (${id}, ${`t070_${id.slice(0, 8)}`}, 'Test Plan', 0)`;
  return id;
};

const payment = () => ({
  id: randomUUID(),
  amount_paise: 149900,
  paid_on: '2026-12-01',
  method: 'upi',
  reference: 'TEST-REF-1',
  note: null,
});

/** Autopay through the stand-in payment company (T-113). */
const practiceAutopay = () =>
  boss.browser.call('PUT', '/api/admin/integrations/payments', {
    provider_id: 'fake',
    settings: {},
    secrets: {},
  });
const autopayTerms = () => ({
  amount_paise: 100000,
  max_paise: 150000,
  billing_period: 'monthly',
  first_charge_on: '2099-01-01',
  ends_on: null,
});
const approvedAutopay = async () => {
  await practiceAutopay();
  const [clinicId, id] = [await spareClinic(), randomUUID()];
  await s.control`INSERT INTO clinic_autopays (id, clinic_id, provider, live, amount_paise, max_paise,
      billing_period, first_charge_on, status, mandate_ref, approved_at)
    VALUES (${id}, ${clinicId}, 'fake', false, 100000, 150000, 'monthly', '2099-01-01', 'active',
            ${`soma-${randomUUID()}`}, now())`;
  return { clinicId, id };
};

const spareClinic = async () => {
  const id = randomUUID();
  await s.control`INSERT INTO clinics (id, name, slug, data_region)
    VALUES (${id}, 'Test Spare Clinic', ${`spare-${id.slice(0, 8)}`}, 'ap-mumbai-1')`;
  return id;
};

/** A pending invitation to clinic A, made through the API. */
async function clinicInvite(): Promise<string> {
  const email = `t074-invite-${randomUUID()}@example.test`;
  await boss.browser.call('POST', `/api/admin/clinics/${w.a.clinicId}/staff`, {
    email,
    full_name: 'Test Invitee',
    role: 'nurse',
  });
  const [row] = await s.control<{ id: string }[]>`
    SELECT id FROM clinic_invites WHERE email = ${email}`;
  return (row as { id: string }).id;
}

/** A new active nurse of clinic A; returns the membership id. */
async function nurse(): Promise<string> {
  const person = await signedIn(null);
  await boss.browser.call('POST', `/api/admin/clinics/${w.a.clinicId}/staff`, {
    email: person.browser.email,
    full_name: 'Test Nurse',
    role: 'nurse',
  });
  const [row] = await s.control<{ id: string }[]>`
    SELECT m.id FROM clinic_memberships m JOIN users u ON u.id = m.user_id
     WHERE u.email = ${person.browser.email} AND m.clinic_id = ${w.a.clinicId}`;
  return (row as { id: string }).id;
}

/** Another phone each time, so that every save changes something. */
const agreementDetails = () => ({
  owner_name: 'Test Provider',
  address: 'Test Street 1, Testpur',
  contact_number: `+91 90000 ${String(10000 + Math.floor(Math.random() * 90000))}`,
  email: 'provider@example.test',
  courts: 'Testpur',
  support_hours: 'Monday to Saturday, 9 am to 7 pm',
  gstin: null,
});

const ROUTES: Record<string, RouteCase> = {
  'GET /api/admin/whoami': { levels: SUPER },
  'GET /api/admin/access': { levels: ALL },
  'POST /api/admin/access/accept': {
    levels: ALL,
    change: async () => {
      const by = await signedIn(null);
      await pendingInvite(by.browser.email);
      return { path: '/api/admin/access/accept', by };
    },
  },
  'GET /api/admin/overview': { levels: SUPER },
  'GET /api/admin/clinics': { levels: WITH_SUPPORT },
  'GET /api/admin/clinics/:id': { levels: WITH_SUPPORT },
  'PUT /api/admin/clinics/:id/checks/:check': {
    levels: SUPER,
    change: async () => {
      // Whatever it is now, the other way round.
      const [row] = await s.control`
        SELECT off FROM clinic_check_changes
         WHERE clinic_id = ${w.a.clinicId} AND check_id = 'schedule'
         ORDER BY changed_at DESC LIMIT 1`;
      return {
        path: `/api/admin/clinics/${w.a.clinicId}/checks/schedule`,
        body: row?.off ? { off: false } : { off: true, reason: 'Made-up reason' },
      };
    },
  },
  'GET /api/admin/clinics/:id/whatsapp': { levels: SUPER },
  'PUT /api/admin/clinics/:id/whatsapp': {
    levels: SUPER,
    change: async () => ({
      path: `/api/admin/clinics/${w.a.clinicId}/whatsapp`,
      body: { enabled: true, monthly_limit: 500 },
    }),
  },
  'GET /api/admin/whatsapp': { levels: SUPER },
  'PUT /api/admin/whatsapp/setup': {
    levels: SUPER,
    change: async () => {
      const [row] = await s.control`SELECT business_verified_at AS at FROM whatsapp_live`;
      return {
        path: '/api/admin/whatsapp/setup',
        body: { step: 'business', done: row?.at === null },
      };
    },
  },
  'POST /api/admin/whatsapp/live': {
    levels: SUPER,
    change: async () => {
      // A yes that somebody gave before; a no is always possible.
      await s.control`
        INSERT INTO provider_configs (kind, provider_id, enabled, settings, secret_enc)
        VALUES ('whatsapp', 'meta_cloud', true, '{"phoneNumberId":"12345"}'::jsonb, 'made-up')
        ON CONFLICT (kind) DO UPDATE SET provider_id = 'meta_cloud', enabled = true,
          settings = EXCLUDED.settings, secret_enc = EXCLUDED.secret_enc`;
      await s.control`UPDATE whatsapp_live SET india_storage_for = '12345',
        config_version = (SELECT version FROM provider_configs WHERE kind = 'whatsapp')`;
      return { path: '/api/admin/whatsapp/live', body: { live: false, confirm: true } };
    },
  },
  'POST /api/admin/whatsapp/test': {
    levels: SUPER,
    change: async () => {
      // Keys that can't be read, so the attempt is recorded and nothing is sent.
      await s.control`
        INSERT INTO provider_configs (kind, provider_id, enabled, settings, secret_enc, secret_hints)
        VALUES ('whatsapp', 'meta_cloud', true, '{"phoneNumberId":"12345"}'::jsonb, 'made-up',
                '{"testNumbers":"…0001"}'::jsonb)
        ON CONFLICT (kind) DO UPDATE SET provider_id = 'meta_cloud', enabled = true,
          settings = EXCLUDED.settings, secret_enc = EXCLUDED.secret_enc,
          secret_hints = EXCLUDED.secret_hints`;
      await s.control`UPDATE whatsapp_live SET test_status = NULL`;
      return { path: '/api/admin/whatsapp/test' };
    },
  },
  'GET /api/admin/clinics/:id/google-scribe': { levels: SUPER },
  'PUT /api/admin/clinics/:id/google-scribe': {
    levels: SUPER,
    change: async () => ({
      path: `/api/admin/clinics/${w.a.clinicId}/google-scribe`,
      body: {
        enabled: false,
        monthly_limit_inr: 500,
        agreement_in_use: true,
        consent_in_use: false,
        memory_copy_off: false,
      },
    }),
  },
  'POST /api/admin/google-scribe/check': {
    levels: SUPER,
    recordOnly: true,
    change: () => Promise.resolve({ path: '/api/admin/google-scribe/check' }),
  },
  'POST /api/admin/clinics': {
    levels: SUPER,
    change: async () => ({
      path: '/api/admin/clinics',
      body: {
        name: 'Test Walk Clinic',
        city: 'Pune',
        owner_email: `t070-owner-${randomUUID()}@example.test`,
        starting_docks: ['billing'],
      },
    }),
  },
  'PATCH /api/admin/clinics/:id': {
    levels: SUPER,
    // A clinic of its own: other tests read clinic A by name.
    change: async () => ({
      path: `/api/admin/clinics/${await spareClinic()}`,
      body: {
        name: `Test Renamed ${randomUUID().slice(0, 8)}`,
        city: 'Pune',
        address: '1 Test Road',
        slug: `test-${randomUUID().slice(0, 8)}`,
      },
    }),
  },
  'POST /api/admin/clinics/:id/staff': {
    levels: SUPER,
    change: async () => ({
      path: `/api/admin/clinics/${w.a.clinicId}/staff`,
      body: {
        email: `t074-staff-${randomUUID()}@example.test`,
        full_name: 'Test Nurse',
        role: 'nurse',
      },
    }),
  },
  'POST /api/admin/clinics/:id/invites/:inviteId/send': {
    levels: SUPER,
    change: async () => {
      const invite = await clinicInvite();
      await s.control`DELETE FROM clinic_invite_emails WHERE clinic_id = ${w.a.clinicId}`;
      return { path: `/api/admin/clinics/${w.a.clinicId}/invites/${invite}/send` };
    },
  },
  'DELETE /api/admin/clinics/:id/invites/:inviteId': {
    levels: SUPER,
    change: async () => {
      const invite = await clinicInvite();
      return { path: `/api/admin/clinics/${w.a.clinicId}/invites/${invite}` };
    },
  },
  'PATCH /api/admin/clinics/:id/staff/:memberId': {
    levels: SUPER,
    change: async () => ({
      path: `/api/admin/clinics/${w.a.clinicId}/staff/${await nurse()}`,
      body: { role: 'receptionist' },
    }),
  },
  'DELETE /api/admin/clinics/:id/staff/:memberId': {
    levels: SUPER,
    change: async () => ({
      path: `/api/admin/clinics/${w.a.clinicId}/staff/${await nurse()}`,
    }),
  },
  'PUT /api/admin/clinics/:id/subscription': {
    levels: SUPER,
    change: async () => ({
      path: `/api/admin/clinics/${w.a.clinicId}/subscription`,
      body: { status: 'past_due' },
    }),
  },
  'GET /api/admin/clinics/:id/deals': { levels: SUPER },
  'POST /api/admin/clinics/:id/deals': {
    levels: SUPER,
    change: async () => {
      const [newest] = await s.control<{ v: number }[]>`
        SELECT max(version)::int AS v FROM clinic_deals WHERE clinic_id = ${w.a.clinicId}`;
      return {
        path: `/api/admin/clinics/${w.a.clinicId}/deals`,
        body: {
          based_on_version: newest?.v ?? 0,
          effective_on: null,
          template_plan_id: null,
          name: 'Test Deal',
          billing_period: 'monthly',
          amount_paise: 149900,
          gst: 'extra',
          setup_fee_paise: 0,
          discount_paise: 0,
          discount_ends_on: null,
          features: { billing: { addon_price_paise: 49900, limits: {} } },
          trial_ends_on: null,
          starts_on: '2026-12-01',
          renews_on: null,
          notes: 'Test private note',
        },
      };
    },
  },
  'PUT /api/admin/clinics/:id/docks/:dockId': {
    levels: SUPER,
    change: async () => ({
      path: `/api/admin/clinics/${w.a.clinicId}/docks/tv-board`,
      body: { enabled: false, source: 'override' },
    }),
  },
  'PUT /api/admin/clinics/:id/scribe': {
    levels: SUPER,
    change: async () => ({
      path: `/api/admin/clinics/${w.a.clinicId}/scribe`,
      body: { live: false },
    }),
  },
  'GET /api/admin/requests': { levels: WITH_SUPPORT },
  'POST /api/admin/requests/:id/resolve': {
    levels: WITH_SUPPORT,
    change: async () => ({
      path: `/api/admin/requests/${await openRequest()}/resolve`,
      body: { decision: 'decline' },
      by: support,
    }),
  },
  'GET /api/admin/support': { levels: WITH_SUPPORT },
  'PATCH /api/admin/support/:id': {
    levels: WITH_SUPPORT,
    change: async () => {
      const [row] = await s.control<{ id: string }[]>`
        INSERT INTO support_submissions (
          kind, status, reporter_name, reporter_email, category, subject, message
        ) VALUES (
          'contact', 'open', 'Test Visitor', 'visitor@example.test', 'demo',
          'Demo enquiry', 'Interested in trying Soma.'
        )
        RETURNING id`;
      return {
        path: `/api/admin/support/${row?.id ?? ''}`,
        body: { status: 'in_progress', admin_note: 'Looking into it' },
        by: support,
      };
    },
  },
  'GET /api/admin/catalog': { levels: SUPER },
  'POST /api/admin/plans': {
    levels: SUPER,
    change: async () => ({
      path: '/api/admin/plans',
      body: {
        key: `t070_${randomUUID().slice(0, 8)}`,
        name: 'Test Plan',
        monthly_price_paise: 149900,
        dock_ids: ['billing'],
      },
    }),
  },
  'PUT /api/admin/plans/:planId/docks/:dockId': {
    levels: SUPER,
    change: async () => {
      const id = randomUUID();
      await s.control`INSERT INTO plans (id, key, name, monthly_price_paise)
        VALUES (${id}, ${`t070_${id.slice(0, 8)}`}, 'Test Plan', 0)`;
      return { path: `/api/admin/plans/${id}/docks/billing`, body: { enabled: true } };
    },
  },
  'PUT /api/admin/plans/:planId': {
    levels: SUPER,
    change: async () => ({
      path: `/api/admin/plans/${await testPlan()}`,
      body: { name: 'Test Plan renamed', monthly_price_paise: 99900, active: false },
    }),
  },
  'POST /api/admin/plans/:planId/copy': {
    levels: SUPER,
    change: async () => ({
      path: `/api/admin/plans/${await testPlan()}/copy`,
      body: { key: `t073_${randomUUID().slice(0, 8)}`, name: 'Test Copy' },
    }),
  },
  'GET /api/admin/payments': { levels: SUPER },
  'GET /api/admin/payments/all': { levels: SUPER },
  'GET /api/admin/clinics/:id/payments': { levels: SUPER },
  'POST /api/admin/clinics/:id/payments': {
    levels: SUPER,
    change: async () => ({ path: `/api/admin/clinics/${w.a.clinicId}/payments`, body: payment() }),
  },
  'POST /api/admin/clinics/:id/payments/:paymentId/reverse': {
    levels: SUPER,
    change: async () => {
      const body = payment();
      const base = `/api/admin/clinics/${w.a.clinicId}/payments`;
      await boss.browser.call('POST', base, body);
      return { path: `${base}/${body.id}/reverse`, body: { reason: 'Test wrong entry' } };
    },
  },
  'POST /api/admin/clinics/:id/payments/:paymentId/bill-email': {
    levels: SUPER,
    change: async () => {
      const body = payment();
      const base = `/api/admin/clinics/${w.a.clinicId}/payments`;
      await boss.browser.call('POST', base, body);
      // A new bill is on its way by itself: this one has been sent.
      await s.control`UPDATE clinic_bills SET mail = NULL WHERE payment_id = ${body.id}`;
      return { path: `${base}/${body.id}/bill-email`, body: {} };
    },
  },
  'PUT /api/admin/agreement-details': {
    levels: SUPER,
    change: async () => ({ path: '/api/admin/agreement-details', body: agreementDetails() }),
  },
  'GET /api/admin/clinics/:id/agreement': { levels: SUPER },
  'POST /api/admin/clinics/:id/agreement': {
    levels: SUPER,
    change: async () => {
      await boss.browser.call('PUT', '/api/admin/agreement-details', agreementDetails());
      return {
        path: `/api/admin/clinics/${w.a.clinicId}/agreement`,
        body: { price_fixed_months: 12, medicine_details_signed: false },
      };
    },
  },
  'DELETE /api/admin/clinics/:id/agreement': {
    levels: SUPER,
    change: async () => {
      const path = `/api/admin/clinics/${w.a.clinicId}/agreement`;
      await boss.browser.call('PUT', '/api/admin/agreement-details', agreementDetails());
      await boss.browser.call('POST', path, { price_fixed_months: 12 });
      return { path };
    },
  },
  'GET /api/admin/autopay': { levels: SUPER },
  'PUT /api/admin/autopay/setup': {
    levels: SUPER,
    change: async () => {
      // The other way round each time, so that every run changes something.
      const [row] = await s.control`SELECT tried_at FROM autopay_live`;
      return {
        path: '/api/admin/autopay/setup',
        body: { step: 'tried', done: row?.tried_at === null },
      };
    },
  },
  'POST /api/admin/autopay/live': {
    levels: SUPER,
    change: async () => {
      // Made-up bytes in place of saved keys: they are never opened here.
      await s.control`INSERT INTO provider_configs (kind, provider_id, enabled, settings, secret_enc)
        VALUES ('payments', 'razorpay', true, '{"environment": "live"}', 'v1.made.up')
        ON CONFLICT (kind) DO UPDATE SET provider_id = 'razorpay', enabled = true,
          settings = EXCLUDED.settings, secret_enc = EXCLUDED.secret_enc`;
      return { path: '/api/admin/autopay/live', body: { live: true, confirm: true } };
    },
  },
  'GET /api/admin/clinics/:id/autopay': { levels: SUPER },
  'POST /api/admin/clinics/:id/autopay': {
    levels: SUPER,
    change: async () => {
      await practiceAutopay();
      return { path: `/api/admin/clinics/${w.a.clinicId}/autopay`, body: autopayTerms() };
    },
  },
  'PUT /api/admin/clinics/:id/autopay/:autopayId': {
    levels: SUPER,
    change: async () => {
      const { clinicId, id } = await approvedAutopay();
      return {
        path: `/api/admin/clinics/${clinicId}/autopay/${id}`,
        body: { amount_paise: 90000 },
      };
    },
  },
  'POST /api/admin/clinics/:id/autopay/:autopayId/status': {
    levels: SUPER,
    change: async () => {
      const { clinicId, id } = await approvedAutopay();
      return {
        path: `/api/admin/clinics/${clinicId}/autopay/${id}/status`,
        body: { action: 'pause' },
      };
    },
  },
  'GET /api/admin/system/drugs': { levels: SUPER },
  // These change the patient database, so `recordOnly`: the tests under "medicine lists" look there.
  'GET /api/admin/system/drugs/lists': { levels: SUPER },
  'GET /api/admin/system/drugs/lists/:id/changes': { levels: SUPER },
  'POST /api/admin/system/drugs/lists': {
    levels: SUPER,
    recordOnly: true,
    change: async () => ({
      path: LISTS,
      body: { release: '2026-12-15', brand_count: 1, left_out_count: 0 },
    }),
  },
  'POST /api/admin/system/drugs/lists/:id/rows': {
    levels: SUPER,
    recordOnly: true,
    change: async () => ({
      path: `${LISTS}/${await startedList()}/rows`,
      body: { rows: [listRow()] },
    }),
  },
  'POST /api/admin/system/drugs/lists/:id/ready': {
    levels: SUPER,
    recordOnly: true,
    change: async () => ({ path: `${LISTS}/${await filledList()}/ready` }),
  },
  'POST /api/admin/system/drugs/lists/:id/activate': {
    levels: SUPER,
    recordOnly: true,
    change: async () => ({
      path: `${LISTS}/${await readyList()}/activate`,
      body: { expected_active: await liveList() },
    }),
  },
  'DELETE /api/admin/system/drugs/lists/:id': {
    levels: SUPER,
    recordOnly: true,
    change: async () => ({ path: `${LISTS}/${await readyList()}` }),
  },
  'GET /api/admin/system/drugs/review-sheet': { levels: SUPER },
  'POST /api/admin/system/drugs/reviews': {
    levels: SUPER,
    recordOnly: true,
    change: async () => {
      await s.patient`INSERT INTO salts (name, source) VALUES ('tfakesalt', 'cdci')
        ON CONFLICT DO NOTHING`;
      return { path: '/api/admin/system/drugs/reviews', body: signature() };
    },
  },
  'GET /api/admin/system/ai-ops': { levels: SUPER },
  'PUT /api/admin/system/data-mode': {
    levels: SUPER,
    change: async () => ({
      path: '/api/admin/system/data-mode',
      body: { data_mode: 'synthetic' },
    }),
  },
  'GET /api/admin/integrations': { levels: SUPER },
  'GET /api/admin/integrations/runtime-status': { levels: SUPER },
  'PUT /api/admin/integrations/:kind': {
    levels: SUPER,
    change: async () => ({
      path: '/api/admin/integrations/whatsapp',
      body: { provider_id: 'wa_me', settings: {}, secrets: {} },
    }),
  },
  'POST /api/admin/integrations/:kind/test': {
    levels: SUPER,
    recordOnly: true,
    change: async () => ({
      path: '/api/admin/integrations/storage/test',
      body: { provider_id: 'postgres', settings: {}, secrets: {} },
    }),
  },
  'POST /api/admin/integrations/:kind/disable': {
    levels: SUPER,
    change: async () => {
      await s.control`INSERT INTO provider_configs (kind, provider_id, enabled)
        VALUES ('whatsapp', 'wa_me', true) ON CONFLICT (kind) DO UPDATE SET enabled = true`;
      return { path: '/api/admin/integrations/whatsapp/disable' };
    },
  },
  'GET /api/admin/people': { levels: SUPER },
  'POST /api/admin/people/invites': {
    levels: SUPER,
    change: async () => ({
      path: '/api/admin/people/invites',
      body: { email: `T070-${randomUUID()}@example.test`, level: 'editor' },
    }),
  },
  'DELETE /api/admin/people/invites/:id': {
    levels: SUPER,
    change: async () => ({ path: `/api/admin/people/invites/${(await pendingInvite()).id}` }),
  },
  'PUT /api/admin/people/:id/level': {
    levels: SUPER,
    change: async () => ({
      path: `/api/admin/people/${(await makePerson('editor')).id}/level`,
      body: { level: 'support' },
    }),
  },
  'POST /api/admin/people/:id/reset-authenticator': {
    levels: SUPER,
    change: async () => ({
      path: `/api/admin/people/${(await signedIn('editor')).id}/reset-authenticator`,
    }),
  },
  'DELETE /api/admin/people/:id': {
    levels: SUPER,
    change: async () => ({ path: `/api/admin/people/${(await makePerson('editor')).id}` }),
  },
  'GET /api/admin/history': { levels: SUPER },
  'GET /api/admin/history/export': { levels: SUPER },
  'GET /api/admin/safety': { levels: WITH_SUPPORT },
  'GET /api/admin/content': { levels: WITH_EDITOR },
  'GET /api/admin/content/:key': { levels: WITH_EDITOR },
  'PUT /api/admin/content/:key/draft': {
    levels: WITH_EDITOR,
    change: async () => {
      await s.control`DELETE FROM content_drafts WHERE key = 'home.headline'`;
      return {
        path: '/api/admin/content/home.headline/draft',
        body: { lang: 'en', revision: null, value: { text: 'Made-up headline' } },
        by: editor,
      };
    },
  },
  'POST /api/admin/content/:key/publish': {
    levels: SUPER,
    change: async () => ({
      path: '/api/admin/content/home.headline/publish',
      body: { lang: 'en', revision: await contentDraft() },
    }),
  },
  'POST /api/admin/content/:key/restore': {
    levels: SUPER,
    change: async () => {
      for (let i = 0; i < 2; i += 1) {
        const body = { lang: 'en', revision: await contentDraft() };
        await boss.browser.call('POST', '/api/admin/content/home.headline/publish', body);
      }
      return {
        path: '/api/admin/content/home.headline/restore',
        body: { lang: 'en', version: 1 },
      };
    },
  },
};

const methodOf = (route: string) => route.split(' ')[0] ?? '';
const examplePath = (route: string) =>
  (route.split(' ')[1] ?? '')
    .replace(/clinics\/:id/, () => `clinics/${w.a.clinicId}`)
    .replace(/content\/:key/, 'content/home.headline')
    .replace(':dockId', 'billing')
    .replace(':kind', 'whatsapp')
    .replace(/:\w+/g, () => randomUUID());

const send = async (route: string, attempt: Attempt) =>
  (attempt.by ?? boss).browser.call(methodOf(route), attempt.path, attempt.body);

describe('every admin route', () => {
  it('is listed in ROUTES, and the ones that change something say how', () => {
    const registered = app.routes
      .filter((r) => r.method !== 'ALL' && r.path.startsWith('/api/admin/'))
      .map((r) => `${r.method} ${r.path}`);
    expect([...new Set(registered)].sort()).toEqual(Object.keys(ROUTES).sort());
    const unexplained = Object.entries(ROUTES)
      .filter(([route, r]) => methodOf(route) !== 'GET' && !r.change)
      .map(([route]) => route);
    expect(unexplained).toEqual([]);
  });

  const changing = Object.entries(ROUTES).filter(([, r]) => r.change);

  it.each(changing)('%s writes who, what, old and new value', async (route, r) => {
    const attempt = await r.change?.();
    if (!attempt) return;
    const before = await snapshot();
    const rows = await auditCount();
    const res = await send(route, attempt);
    expect(res.text).toContain('"ok":true');
    expect(await auditCount()).toBe(rows + 1);
    const row = await lastAudit();
    expect(row?.actor_user_id).toBe((attempt.by ?? boss).id);
    expect(row?.metadata).toHaveProperty('before');
    expect(row?.metadata).toHaveProperty('after');
    expect(JSON.stringify(row)).not.toContain('@example.test');
    if (!r.recordOnly) expect(await snapshot()).not.toBe(before);
  });

  it.each(changing)('%s changes nothing when the history cannot be saved', async (route, r) => {
    const attempt = await r.change?.();
    if (!attempt) return;
    const before = await snapshot();
    await withBrokenHistory(async () => {
      expect((await send(route, attempt)).status).toBeGreaterThanOrEqual(500);
    });
    expect(await snapshot()).toBe(before);
  });
});

describe('levels', () => {
  it.each(Object.entries(ROUTES))('%s is open to the right levels only', async (route, r) => {
    if (route.endsWith('/accept')) return; // Its own tests are below.
    const people = { super_admin: boss, editor, support };
    for (const level of ALL) {
      const res = await people[level].browser.call(methodOf(route), examplePath(route));
      const allowed = (r.levels as readonly string[]).includes(level);
      if (!allowed) {
        expect([level, res.status, res.body.code]).toEqual([level, 403, 'FORBIDDEN']);
      } else {
        expect([level, res.body.code]).not.toEqual([level, 'FORBIDDEN']);
        if (methodOf(route) === 'GET') expect([level, res.status]).toEqual([level, 200]);
      }
    }
    const signedOut = await new Browser('nobody@example.test').call(
      methodOf(route),
      examplePath(route),
    );
    expect(signedOut.status).toBe(401);
  });

  it('Support declines an open request, but cannot approve or reopen one', async () => {
    const id = await openRequest();
    const path = `/api/admin/requests/${id}/resolve`;
    const approve = { decision: 'approve_paid' };
    expect((await support.browser.call('POST', path, approve)).status).toBe(403);
    expect((await support.browser.call('POST', path, { decision: 'decline' })).status).toBe(200);
    const again = await support.browser.call('POST', path, { decision: 'decline' });
    expect([again.status, again.body.code]).toEqual([409, 'ALREADY_ANSWERED']);
  });

  it('the database refuses what the API would, for Support and Editor', async () => {
    const writes: [string, unknown[]][] = [
      [`UPDATE clinics SET name = 'x' WHERE id = $1`, [w.a.clinicId]],
      [`UPDATE plans SET monthly_price_paise = 1 WHERE id = $1`, [w.planId]],
      [`UPDATE clinic_subscriptions SET status = 'active' WHERE clinic_id = $1`, [w.a.clinicId]],
      [`UPDATE clinic_dock_overrides SET enabled = true WHERE clinic_id = $1`, [w.a.clinicId]],
      [`UPDATE clinic_deals SET amount_paise = 1 WHERE clinic_id = $1`, [w.a.clinicId]],
      [
        `INSERT INTO clinic_deals (clinic_id, version, name, billing_period, amount_paise, gst,
                                   features, starts_on, created_by)
         VALUES ($1, 99, 'x', 'monthly', 0, 'extra', '{}', '2026-12-01', app.current_user_id())`,
        [w.a.clinicId],
      ],
      [`UPDATE clinic_scribe_settings SET live = true WHERE clinic_id = $1`, [w.a.clinicId]],
      [`UPDATE system_settings SET data_mode = 'real'`, []],
      [`UPDATE provider_configs SET enabled = false`, []],
      [`UPDATE dock_requests SET status = 'approved' WHERE clinic_id = $1`, [w.b.clinicId]],
      [`UPDATE users SET is_super_admin = true WHERE id = app.current_user_id()`, []],
      [`INSERT INTO admin_staff (user_id, level) VALUES (app.current_user_id(), 'support')`, []],
      [`DELETE FROM admin_staff`, []],
      [`UPDATE admin_invites SET level = 'super_admin'`, []],
      [`SELECT app.set_admin_level(app.current_user_id(), 'super_admin')`, []],
      [`SELECT app.remove_admin($1)`, [boss.id]],
      [`SELECT app.reset_admin_authenticator($1)`, [boss.id]],
      [`SELECT app.invite_admin(gen_random_uuid(), 'x@example.test', 'super_admin')`, []],
      [
        `INSERT INTO platform_audit_events (actor_user_id, action, target)
         VALUES (app.current_user_id(), 'plan.created', 'plan:x')`,
        [],
      ],
    ];
    for (const person of [editor, support]) {
      await asRole(s.controlApp, { userId: person.id, clinicId: null }, async (q) => {
        for (const [text, params] of writes) {
          const res = await attempt(q, text, params);
          expect([text, res.ok && res.count > 0]).toEqual([text, false]);
        }
        expect(await q`SELECT * FROM platform_audit_events`).toHaveLength(0);
        expect(await q`SELECT * FROM provider_configs`).toHaveLength(0);
        expect(await q`SELECT * FROM admin_staff`).toHaveLength(0);
      });
    }
    await asRole(s.controlApp, { userId: editor.id, clinicId: null }, async (q) => {
      expect(await q`SELECT id FROM clinics`).toHaveLength(0);
      expect(await q`SELECT id FROM dock_requests`).toHaveLength(0);
    });
    await asRole(s.controlApp, { userId: support.id, clinicId: null }, async (q) => {
      expect((await q`SELECT id FROM clinics`).length).toBeGreaterThan(1);
    });
  });

  it('no admin level sees a patient record', async () => {
    for (const person of [boss, editor, support]) {
      await asRole(s.patientApp, { userId: person.id, clinicId: w.a.clinicId }, async (q) => {
        for (const table of ['patients', 'encounters', 'prescriptions', 'consents']) {
          const rows = await q.unsafe(`SELECT id FROM ${table}`);
          expect([table, rows.length]).toEqual([table, 0]);
        }
      });
    }
  });

  it('a person lowered while signed in loses the old level at once', async () => {
    const person = await signedIn('super_admin');
    expect((await person.browser.call('GET', '/api/admin/history')).status).toBe(200);
    const lowered = await boss.browser.call('PUT', `/api/admin/people/${person.id}/level`, {
      level: 'support',
    });
    expect(lowered.status).toBe(200);
    expect((await person.browser.call('GET', '/api/admin/history')).status).toBe(403);
    expect((await person.browser.call('GET', '/api/admin/clinics')).status).toBe(200);
    expect((await person.browser.call('GET', '/api/admin/access')).body.level).toBe('support');
    await boss.browser.call('PUT', `/api/admin/people/${person.id}/level`, { level: 'editor' });
    expect((await person.browser.call('GET', '/api/admin/clinics')).status).toBe(403);
  });

  it('every level needs an authenticator code from the last 12 hours', async () => {
    const person = await signedIn('support');
    await s.control`UPDATE sessions SET totp_verified_at = now() - interval '13 hours'
      WHERE user_id = ${person.id}`;
    const res = await person.browser.call('GET', '/api/admin/clinics');
    expect([res.status, res.body.code]).toEqual([403, 'TWO_FACTOR_REQUIRED']);
  });
});

describe('medicine lists', () => {
  const brands = async () =>
    s.patient<{ brand_name: string; listed: boolean; source: string }[]>`
      SELECT brand_name, listed, source FROM drugs_master WHERE clinic_id IS NULL ORDER BY id`;
  const lists = async () => (await boss.browser.call('GET', LISTS)).body.lists;
  const activate = async (id: string, expected_active: string | null) =>
    boss.browser.call('POST', `${LISTS}/${id}/activate`, { expected_active });

  it('shows what changes, takes effect only when made live, and can go back', async () => {
    const before = await liveList();
    const listedBefore = (await brands()).filter((b) => b.listed);
    const id = await startedList();
    const early = await boss.browser.call('POST', `${LISTS}/${id}/ready`);
    expect([early.status, early.body.code]).toEqual([409, 'INCOMPLETE']);
    await boss.browser.call('POST', `${LISTS}/${id}/rows`, {
      rows: [listRow(2, 'tfakesalt nobody signed')],
    });
    await boss.browser.call('POST', `${LISTS}/${id}/ready`);
    const { changes } = (await boss.browser.call('GET', `${LISTS}/${id}/changes`)).body;
    expect(changes).toMatchObject([
      { kind: 'added', total: 1, examples: [{ brand_name: 'Tfakebrand 2', before: null }] },
      { kind: 'changed', total: 0 },
      { kind: 'removed', total: listedBefore.length },
    ]);
    expect((await brands()).filter((b) => b.listed)).toEqual(listedBefore);

    const stale = await activate(id, randomUUID());
    expect([stale.status, stale.body.code]).toEqual([409, 'CHANGED_MEANWHILE']);
    expect((await activate(id, before)).status).toBe(200);
    expect((await lastAudit())?.metadata).toMatchObject({ after: { live_list: '2026-12-15' } });
    expect((await brands()).filter((b) => b.listed)).toMatchObject([
      { brand_name: 'Tfakebrand 2', source: 'cdci' },
    ]);
    const shown = await boss.browser.call('GET', '/api/admin/system/drugs');
    expect(shown.body.items).toMatchObject([
      { brand_name: 'Tfakebrand 2', schedule: null, schedule_confirmed: false },
    ]);

    const [live, earlier] = await lists();
    expect([live.status, earlier.status]).toEqual(['active', 'previous']);
    expect((await activate(earlier.id, id)).status).toBe(200);
    expect((await brands()).filter((b) => b.listed)).toEqual(listedBefore);
    expect((await lists()).find((l: { id: string }) => l.id === id).status).toBe('previous');
  });

  it('the database refuses a list while the history is broken', async () => {
    const id = await readyList();
    const before = await brands();
    await withBrokenHistory(async () => {
      expect((await activate(id, await liveList())).status).toBe(500);
    });
    expect(await brands()).toEqual(before);
    const reviews = async () => (await s.patient`SELECT count(*) AS n FROM salt_reviews`)[0]?.n;
    const n = await reviews();
    await withBrokenHistory(async () => {
      const res = await boss.browser.call('POST', '/api/admin/system/drugs/reviews', signature());
      expect(res.status).toBe(500);
    });
    expect(await reviews()).toBe(n);
  });

  it('a list that takes long to go live still gets its history row', async () => {
    const id = await readyList();
    const live = await liveList();
    const [db] = await s.control<{ name: string }[]>`SELECT current_database() AS name`;
    // The server ends a transaction that waits too long (infra/server/setup.sh: 60 s). Here: 0.3 s.
    await s.control.unsafe(
      `ALTER DATABASE ${db?.name} SET idle_in_transaction_session_timeout = '300ms'`,
    );
    await s.patient.unsafe(`
      CREATE FUNCTION public.t057_slow() RETURNS trigger LANGUAGE plpgsql
        AS $$ BEGIN PERFORM pg_sleep(1); RETURN NULL; END $$;
      CREATE TRIGGER t057_slow AFTER UPDATE ON drug_lists
        FOR EACH STATEMENT EXECUTE FUNCTION public.t057_slow()`);
    try {
      const rows = await auditCount();
      expect((await activate(id, live)).status).toBe(200);
      expect(await auditCount()).toBe(rows + 1);
      expect(await liveList()).toBe(id);
    } finally {
      await s.patient.unsafe('DROP FUNCTION public.t057_slow() CASCADE');
      await s.control.unsafe(
        `ALTER DATABASE ${db?.name} RESET idle_in_transaction_session_timeout`,
      );
    }
  });

  it('a refused command leaves no history row', async () => {
    const rows = await auditCount();
    const unknown = signature('a substance nobody listed');
    const res = await boss.browser.call('POST', '/api/admin/system/drugs/reviews', unknown);
    expect([res.status, res.body.code]).toEqual([400, 'UNKNOWN_SUBSTANCE']);
    expect(res.body.error).toContain('a substance nobody listed');
    expect((await activate(randomUUID(), null)).status).toBe(404);
    expect(await auditCount()).toBe(rows);
  });

  it('a signature needs a pharmacist, a day that is not in the future, and sources', async () => {
    const good = signature();
    const [row] = good.rows;
    for (const bad of [
      { ...good, pharmacist_name: ' ' },
      { ...good, pharmacist_reg_no: '' },
      { ...good, signed_on: '2999-01-01' },
      { ...good, rows: [{ ...row, schedule_source: null }] },
      { ...good, rows: [row, row] },
    ]) {
      const res = await boss.browser.call('POST', '/api/admin/system/drugs/reviews', bad);
      expect([res.status, res.body.code]).toEqual([400, 'VALIDATION_ERROR']);
    }
  });

  it('History never holds the name or number of the pharmacist', async () => {
    const rows = await s.control`SELECT metadata FROM platform_audit_events
      WHERE action = 'medicines.review_saved'`;
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toMatch(/Test Pharmacist|TEST-0001/);
  });
});

describe('admin people', () => {
  it('an invited person joins at the level given, only from the invited address', async () => {
    const guest = await makePerson(null);
    const invited = await boss.browser.call('POST', '/api/admin/people/invites', {
      email: guest.browser.email.toUpperCase(),
      level: 'editor',
    });
    expect(invited.status).toBe(200);
    const list = await boss.browser.call('GET', '/api/admin/people');
    expect(list.body.invites).toContainEqual(
      expect.objectContaining({ email: guest.browser.email, level: 'editor', expired: false }),
    );

    const other = await signedIn(null);
    const nothing = await other.browser.call('POST', '/api/admin/access/accept');
    expect(nothing.body).toEqual({ ok: true, accepted: false });

    await guest.browser.signIn();
    const joined = await guest.browser.call('POST', '/api/admin/access/accept');
    expect(joined.body).toEqual({ ok: true, accepted: true });
    const early = await guest.browser.call('GET', '/api/admin/access');
    expect(early.body.code).toBe('TWO_FACTOR_REQUIRED');
    await guest.browser.enrolAuthenticator();
    expect((await guest.browser.call('GET', '/api/admin/access')).body.level).toBe('editor');

    const twice = await boss.browser.call('POST', '/api/admin/people/invites', {
      email: guest.browser.email,
      level: 'super_admin',
    });
    expect([twice.status, twice.body.code]).toEqual([409, 'ALREADY_ADMIN']);
  });

  it('an expired, cancelled or replaced invitation, or an unproven email, opens nothing', async () => {
    const accept = async (person: Person) =>
      (await person.browser.call('POST', '/api/admin/access/accept')).body.accepted as boolean;

    const late = await signedIn(null);
    const old = await pendingInvite(late.browser.email);
    await s.control`UPDATE admin_invites SET expires_at = now() - interval '1 minute'
      WHERE id = ${old.id}`;
    expect(await accept(late)).toBe(false);

    const cancelled = await signedIn(null);
    const invite = await pendingInvite(cancelled.browser.email);
    await boss.browser.call('DELETE', `/api/admin/people/invites/${invite.id}`);
    expect(await accept(cancelled)).toBe(false);

    const replaced = await signedIn(null);
    for (const level of ['super_admin', 'support']) {
      const body = { email: replaced.browser.email, level };
      await boss.browser.call('POST', '/api/admin/people/invites', body);
    }
    expect(await accept(replaced)).toBe(true);
    const access = await replaced.browser.call('GET', '/api/admin/access');
    expect(access.body.level).toBe('support');

    const unproven = await makePerson(null, false);
    await pendingInvite(unproven.browser.email);
    const [row] = await asRole(
      s.controlApp,
      { userId: unproven.id, clinicId: null },
      (q) => q`SELECT app.accept_admin_invite() AS level`,
    );
    expect(row?.level).toBeNull();
  });

  it('removing someone signs them out and withdraws what they invited', async () => {
    const person = await signedIn('super_admin');
    const guest = await makePerson(null);
    await person.browser.call('POST', '/api/admin/people/invites', {
      email: guest.browser.email,
      level: 'support',
    });
    const res = await boss.browser.call('DELETE', `/api/admin/people/${person.id}`);
    expect(res.status).toBe(200);
    expect(await sessionsOf(person.id)).toBe(0);
    expect((await person.browser.call('GET', '/api/admin/access')).status).toBe(401);
    const [invite] = await s.control`SELECT status FROM admin_invites
      WHERE email = ${guest.browser.email}`;
    expect(invite?.status).toBe('revoked');
    const [left] = await asRole(
      s.controlApp,
      { userId: person.id, clinicId: null },
      (q) => q`SELECT app.admin_level() AS level`,
    );
    expect(left?.level).toBeNull();
    expect((await boss.browser.call('DELETE', `/api/admin/people/${person.id}`)).status).toBe(404);
  });

  it('a reset ends the sessions and asks for a new authenticator; nobody resets their own', async () => {
    const person = await signedIn('support');
    const path = `/api/admin/people/${person.id}/reset-authenticator`;
    expect((await boss.browser.call('POST', path)).status).toBe(200);
    expect(await sessionsOf(person.id)).toBe(0);
    expect((await person.browser.signIn()).body.twoFactorRedirect).toBeUndefined();
    const blocked = await person.browser.call('GET', '/api/admin/clinics');
    expect(blocked.body.code).toBe('TWO_FACTOR_REQUIRED');
    await person.browser.enrolAuthenticator();
    expect((await person.browser.call('GET', '/api/admin/clinics')).status).toBe(200);

    const own = await boss.browser.call('POST', `/api/admin/people/${boss.id}/reset-authenticator`);
    expect([own.status, own.body.code]).toEqual([409, 'SELF_RESET']);
  });

  it('nobody can remove or lower the first Super Admin: not another one, not themselves', async () => {
    const first = await signedIn('super_admin');
    const other = await signedIn('super_admin');
    await s.control`INSERT INTO first_super_admin (user_id) VALUES (${first.id})`;
    try {
      const path = `/api/admin/people/${first.id}`;
      const before = await auditCount();
      for (const { browser } of [other, first]) {
        const removed = await browser.call('DELETE', path);
        expect([removed.status, removed.body.code]).toEqual([409, 'FIRST_SUPER_ADMIN']);
        for (const level of ['editor', 'support']) {
          const lowered = await browser.call('PUT', `${path}/level`, { level });
          expect([lowered.status, lowered.body.code]).toEqual([409, 'FIRST_SUPER_ADMIN']);
        }
      }
      expect(await auditCount()).toBe(before);
      expect(await sessionsOf(first.id)).toBe(1);

      // Nor from behind the API, and the app cannot hand the place to someone else.
      await expect(s.control`DELETE FROM users WHERE id = ${first.id}`).rejects.toThrow(
        /first super/,
      );
      await expect(
        s.control`UPDATE users SET is_super_admin = false WHERE id = ${first.id}`,
      ).rejects.toThrow(/first super/);
      await asRole(s.controlApp, { userId: other.id, clinicId: null }, async (q) => {
        for (const [text, params] of [
          [`DELETE FROM first_super_admin`, []],
          [`UPDATE first_super_admin SET user_id = $1`, [other.id]],
          [`SELECT app.remove_admin($1)`, [first.id]],
        ] as [string, unknown[]][]) {
          expect([text, (await attempt(q, text, params)).ok]).toEqual([text, false]);
        }
      });

      const { people } = (await other.browser.call('GET', '/api/admin/people')).body as {
        people: { user_id: string; is_first: boolean }[];
      };
      expect(people.filter((p) => p.is_first).map((p) => p.user_id)).toEqual([first.id]);

      // A lost phone can still be replaced, and the others can still be removed.
      expect((await other.browser.call('POST', `${path}/reset-authenticator`)).status).toBe(200);
      expect((await boss.browser.call('DELETE', `/api/admin/people/${other.id}`)).status).toBe(200);
    } finally {
      await s.control`DELETE FROM first_super_admin`;
    }
  });

  it('the last Super Admin cannot be removed or lowered, also when two leave at once', async () => {
    const others = await s.control<{ id: string }[]>`
      SELECT id FROM users WHERE is_super_admin AND id <> ${boss.id}`;
    const ids = others.map((row) => row.id);
    await s.control`UPDATE users SET is_super_admin = false WHERE id = ANY(${ids}::uuid[])`;
    try {
      const path = `/api/admin/people/${boss.id}`;
      const removed = await boss.browser.call('DELETE', path);
      expect([removed.status, removed.body.code]).toEqual([409, 'LAST_SUPER_ADMIN']);
      const lowered = await boss.browser.call('PUT', `${path}/level`, { level: 'editor' });
      expect([lowered.status, lowered.body.code]).toEqual([409, 'LAST_SUPER_ADMIN']);
      await expect(s.control`DELETE FROM users WHERE id = ${boss.id}`).rejects.toThrow();
      await expect(
        s.control`UPDATE users SET is_super_admin = false WHERE id = ${boss.id}`,
      ).rejects.toThrow();

      const second = await signedIn('super_admin');
      const both = await Promise.all([
        boss.browser.call('PUT', `${path}/level`, { level: 'editor' }),
        second.browser.call('PUT', `/api/admin/people/${second.id}/level`, { level: 'editor' }),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      const left = await s.control`SELECT id FROM users WHERE is_super_admin`;
      expect(left).toHaveLength(1);
    } finally {
      await s.control`UPDATE users SET is_super_admin = true
        WHERE id = ANY(${[...ids, boss.id]}::uuid[])`;
      await s.control`DELETE FROM admin_staff WHERE user_id = ${boss.id}`;
    }
  });
});

describe('history and safety', () => {
  it('stores a key as "changed", never the key or its last letters', async () => {
    const key = `t070-fake-value-${randomUUID()}`;
    const res = await boss.browser.call('PUT', '/api/admin/integrations/ai', {
      provider_id: 'gemini_dev',
      settings: { modelId: 'gemini-2.5-flash' },
      secrets: { apiKey: key },
    });
    expect(res.status).toBe(200);
    const row = await lastAudit();
    expect(row?.metadata.after).toMatchObject({ keys: { apiKey: 'changed' } });
    expect(JSON.stringify(row)).not.toContain(key.slice(-4));
    await boss.browser.call('POST', '/api/admin/integrations/ai/disable');
  });

  it('filters by kind, person and day, and turns ids into names', async () => {
    await boss.browser.call('PUT', `/api/admin/clinics/${w.a.clinicId}/docks/tv-board`, {
      enabled: true,
      source: 'override',
    });
    const mine = await boss.browser.call(
      'GET',
      `/api/admin/history?group=features&person=${boss.id}`,
    );
    expect(mine.body.items[0]).toMatchObject({
      what: 'Changed a feature for a clinic',
      where: expect.stringContaining('Test Clinic A'),
      who: 'Test Person',
    });
    const actions = (mine.body.items as { action: string }[]).map((i) => i.action);
    expect(actions).not.toContain('admin.invited');
    const none = await boss.browser.call('GET', '/api/admin/history?to=2020-01-01');
    expect(none.body).toMatchObject({ items: [], has_more: false });
    const first = await boss.browser.call('GET', '/api/admin/history');
    expect(first.body.items).toHaveLength(20);
    const second = await boss.browser.call('GET', '/api/admin/history?page=2');
    expect(second.body.items[0].id).not.toBe(first.body.items[0].id);
    expect((await boss.browser.call('GET', '/api/admin/history?group=x')).status).toBe(400);
  });

  it('exports the same rows, and a name cannot become a spreadsheet formula', async () => {
    const formula = await signedIn('super_admin');
    await s.control`UPDATE users SET full_name = '=1+1' WHERE id = ${formula.id}`;
    await formula.browser.call('POST', '/api/admin/people/invites', {
      email: `t070-${randomUUID()}@example.test`,
      level: 'editor',
    });
    const res = await boss.browser.call(
      'GET',
      `/api/admin/history/export?group=people&person=${formula.id}`,
    );
    expect(res.status).toBe(200);
    expect(res.text.split('\r\n')).toHaveLength(2);
    expect(res.text).toContain(`"'=1+1"`);
    expect(res.text).toContain('Invited someone to the admin');
  });

  it('lists each safety lock, and notices one that was switched off', async () => {
    const read = async () => {
      const res = await support.browser.call('GET', '/api/admin/safety');
      const locks = res.body.locks as { key: string; state: string }[];
      return Object.fromEntries(locks.map((lock) => [lock.key, lock.state]));
    };
    // The route test above may have left one off.
    await boss.browser.call('PUT', `/api/admin/clinics/${w.a.clinicId}/checks/schedule`, {
      off: false,
    });
    expect(await read()).toEqual({
      scribe_gate: expect.any(String),
      unspoken_doses: 'on',
      medicine_checks: 'on',
      doctor_approval: 'on',
      audio_deletion: 'problem', // No clean-up login in this test.
      india_only: 'on',
      clinic_separation: 'on',
      consent_records: 'on',
      audit_trail: 'on',
    });
    await s.patient`ALTER TABLE consents DISABLE TRIGGER consents_append_only`;
    try {
      expect((await read()).consent_records).toBe('problem');
    } finally {
      await s.patient`ALTER TABLE consents ENABLE TRIGGER consents_append_only`;
    }
  });
});

// ───────────── Prescription checks of one clinic (T-190, D-067) ─────────────

describe('switching a prescription check off', () => {
  const put = (check: string, body: unknown, by = boss) =>
    by.browser.call('PUT', `/api/admin/clinics/${w.b.clinicId}/checks/${check}`, body);
  const offFor = (userId: string) =>
    asRole(s.controlApp, { userId, clinicId: w.b.clinicId }, async (q) => {
      const [row] = await q`SELECT app.checks_off(${w.b.clinicId}::uuid) AS off`;
      return row?.off as string[];
    });

  it('needs a reason, keeps it, and shows it to the admin and the clinic', async () => {
    expect(await offFor(w.b.doctorId)).toEqual([]);
    expect((await put('allergy', { off: true })).status).toBe(400);
    expect((await put('allergy', { off: true, reason: '  no ' })).status).toBe(400);
    const res = await put('allergy', { off: true, reason: 'The clinic asked in writing' });
    expect(res.status).toBe(200);
    // Once more: the first reason stays.
    await put('allergy', { off: true, reason: 'Another reason' });
    const detail = await support.browser.call('GET', `/api/admin/clinics/${w.b.clinicId}`);
    expect(detail.body.checks).toHaveLength(6);
    expect(detail.body.checks[0]).toMatchObject({
      id: 'allergy',
      off: true,
      reason: 'The clinic asked in writing',
    });
    expect(await offFor(w.b.doctorId)).toEqual(['allergy']);
    // Somebody from another clinic learns nothing.
    expect(await offFor(w.a.doctorId)).toEqual([]);

    const safety = await boss.browser.call('GET', '/api/admin/safety');
    const lock = (safety.body.locks as { key: string; state: string; detail: string }[]).find(
      (l) => l.key === 'medicine_checks',
    );
    expect(lock).toMatchObject({ state: 'some_off' });
    expect(lock?.detail).toContain('Test Clinic B');

    expect((await put('allergy', { off: false })).status).toBe(200);
    expect(await offFor(w.b.doctorId)).toEqual([]);
    const rows = await s.control`
      SELECT off, reason FROM clinic_check_changes
       WHERE clinic_id = ${w.b.clinicId} AND check_id = 'allergy' ORDER BY changed_at`;
    expect(rows.map((r) => [r.off, r.reason])).toEqual([
      [true, 'The clinic asked in writing'],
      [false, null],
    ]);
  });

  it('covers the voice test, which the doctor’s list of prescription checks leaves out (T-191)', async () => {
    expect((await put('voice_test', { off: true })).status).toBe(400);
    expect(
      (await put('voice_test', { off: true, reason: 'A made-up reason' }, support)).status,
    ).toBe(403);
    const res = await put('voice_test', { off: true, reason: 'A made-up reason' });
    expect(res.status).toBe(200);
    expect(res.body.checks.at(-1)).toMatchObject({ id: 'voice_test', off: true });
    expect(readChecksOff(await offFor(w.b.doctorId))).toEqual([]);
    const safety = await boss.browser.call('GET', '/api/admin/safety');
    const locks = safety.body.locks as { key: string; state: string; detail: string }[];
    const voice = locks.find((l) => l.key === 'scribe_gate');
    expect(voice?.detail).toContain('Test Clinic B');
    expect(voice?.state).toBe('some_off');
    expect(locks.find((l) => l.key === 'medicine_checks')?.state).toBe('on');
    expect((await put('voice_test', { off: false })).status).toBe(200);
  });

  it('does not exist for consent or any other lock, in the API or the database', async () => {
    for (const check of ['consent', 'recording_consent', 'scribe_gate', 'doctor_approval']) {
      expect((await put(check, { off: true, reason: 'A made-up reason' })).status).toBe(400);
      await expect(
        s.control`INSERT INTO clinic_check_changes (clinic_id, check_id, off, reason, changed_by)
                  VALUES (${w.b.clinicId}, ${check}, true, 'A made-up reason', ${boss.id})`,
      ).rejects.toThrow(/check_id/);
    }
  });

  it('is refused by the database for everyone but a Super Admin, and no row can be edited', async () => {
    const insert = (userId: string) =>
      asRole(
        s.controlApp,
        { userId, clinicId: w.b.clinicId },
        (q) => q`INSERT INTO clinic_check_changes (clinic_id, check_id, off, reason, changed_by)
                 VALUES (${w.b.clinicId}, 'duplicate', true, 'A made-up reason', ${userId})`,
      );
    await expect(insert(w.b.ownerId)).rejects.toThrow(/row-level security/);
    await expect(insert(support.id)).rejects.toThrow(/row-level security/);
    await expect(
      s.control`UPDATE clinic_check_changes SET reason = 'Something else'`,
    ).rejects.toThrow(/append-only/);
    await expect(s.control`DELETE FROM clinic_check_changes`).rejects.toThrow(/append-only/);
  });
});

// ───────────── Setting up a clinic (T-074) ─────────────

describe('clinic setup from the admin', () => {
  const makeClinic = async (ownerEmail: string) => {
    const res = await boss.browser.call('POST', '/api/admin/clinics', {
      name: 'Test Setup Clinic',
      owner_email: ownerEmail,
      owner_name: 'Test Owner',
    });
    expect(res.status).toBe(201);
    return res.body.clinic.id as string;
  };
  const invitesOf = async (id: string) =>
    (await boss.browser.call('GET', `/api/admin/clinics/${id}`)).body.invites as {
      status: string;
      role: string;
    }[];

  it('invites an owner with no account, who joins when they sign in', async () => {
    const owner = new Browser(`t074-owner-${randomUUID()}@example.test`);
    const id = await makeClinic(owner.email);
    expect(await invitesOf(id)).toMatchObject([{ status: 'pending', role: 'owner' }]);

    expect((await owner.signIn()).status).toBe(200);
    expect((await owner.call('GET', '/api/me')).status).toBe(200);
    expect(await invitesOf(id)).toMatchObject([{ status: 'accepted' }]);

    // The only owner cannot be removed or lowered.
    const [member] = await s.control<{ id: string }[]>`
      SELECT id FROM clinic_memberships WHERE clinic_id = ${id}`;
    const path = `/api/admin/clinics/${id}/staff/${(member as { id: string }).id}`;
    const removed = await boss.browser.call('DELETE', path);
    expect([removed.status, removed.body.code]).toEqual([409, 'LAST_OWNER']);
    expect((await boss.browser.call('PATCH', path, { role: 'nurse' })).status).toBe(409);
  });

  it('emails the owner of a new clinic, and someone who has an account', async () => {
    inbox.mails.length = 0;
    const email = `t126-owner-${randomUUID()}@example.test`;
    await makeClinic(email);
    expect(inbox.mails).toHaveLength(1);
    expect(inbox.mails[0]).toMatchObject({
      to: email,
      subject: 'You are invited to Test Setup Clinic on Soma by AnAtom',
    });
    expect(inbox.mails[0]?.text).toContain('Test Person from AnAtom invited you');

    // They signed in before anyone named them: the admin's name is used, once.
    const person = await makePerson(null);
    await s.control`UPDATE users SET full_name = 'New user' WHERE id = ${person.id}`;
    const add = (full_name: string) =>
      boss.browser.call('POST', `/api/admin/clinics/${w.a.clinicId}/staff`, {
        email: person.browser.email,
        full_name,
        role: 'nurse',
      });
    expect((await add('Test Named')).body).toMatchObject({ outcome: 'member', mail: 'sent' });
    expect(inbox.mails[1]?.text).toContain('Hello Test Named,');
    expect((await add('Test Other Name')).body).toMatchObject({ mail: 'wait' });
    const [user] = await s.control`SELECT full_name FROM users WHERE id = ${person.id}`;
    expect(user?.full_name).toBe('Test Named');
  });

  it('removing someone signs them out, unless they work at another clinic', async () => {
    const remove = async (person: Person) => {
      const [m] = await s.control<{ id: string }[]>`SELECT id FROM clinic_memberships
        WHERE clinic_id = ${w.a.clinicId} AND user_id = ${person.id}`;
      const path = `/api/admin/clinics/${w.a.clinicId}/staff/${(m as { id: string }).id}`;
      expect((await boss.browser.call('DELETE', path)).status).toBe(200);
    };
    const [one, two] = [await signedIn(null), await signedIn(null)];
    await s.control`INSERT INTO clinic_memberships (clinic_id, user_id, role) VALUES
      (${w.a.clinicId}, ${one.id}, 'nurse'), (${w.a.clinicId}, ${two.id}, 'nurse'),
      (${w.b.clinicId}, ${two.id}, 'nurse')`;
    await remove(one);
    await remove(two);
    expect(await sessionsOf(one.id)).toBe(0);
    expect((await one.browser.call('GET', '/api/me')).status).toBe(401);
    expect(await sessionsOf(two.id)).toBeGreaterThan(0);
  });

  it('keeps the address for the clinic and lets only the logo upload set the logo', async () => {
    const owner = new Browser(`t074-owner-${randomUUID()}@example.test`);
    const id = await makeClinic(owner.email);
    expect((await owner.signIn()).status).toBe(200);
    await owner.call('GET', '/api/me');

    const clinic = { name: 'Test Setup Clinic', city: null, state: null, address: '2 Test Lane' };
    const letterhead = { mode: 'blank', opening_hours: 'Mon to Sat, 9 to 1' };
    const saved = await owner.call('PUT', '/api/settings', { clinic, letterhead });
    expect(saved.status).toBe(200);
    expect(saved.body.settings.letterhead.opening_hours).toBe('Mon to Sat, 9 to 1');
    const read = await boss.browser.call('GET', `/api/admin/clinics/${id}`);
    expect(read.body.clinic.address).toBe('2 Test Lane');

    const outside = { ...letterhead, logo_url: 'https://example.test/logo.png' };
    expect((await owner.call('PUT', '/api/settings', { letterhead: outside })).status).toBe(400);
    const other = encodeURIComponent(`clinics/${w.a.clinicId}/logos/x.png`);
    expect((await owner.call('GET', `/api/settings/logo?key=${other}`)).status).toBe(403);
  });
});

it('"Multiple doctors" off: the admin cannot add a second doctor either, and is told why (T-186)', async () => {
  const path = `/api/admin/clinics/${w.a.clinicId}/staff`;
  const set = (enabled: boolean) => s.control`
    INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
    VALUES (${w.a.clinicId}, 'multi-doctor', ${enabled}, 'override')
    ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = EXCLUDED.enabled`;
  const doctor_profile = {
    registration_number: 'TEST-186',
    council: 'Test Medical Council',
    qualifications: ['MBBS'],
    specialty: null,
    signature_url: null,
  };
  const invite = () =>
    boss.browser.call('POST', path, {
      email: `t186-${randomUUID()}@example.test`,
      full_name: 'Test Doctor',
      role: 'doctor',
      doctor_profile,
    });
  await set(false);
  for (const refused of [
    await invite(),
    await boss.browser.call('PATCH', `${path}/${await nurse()}`, {
      role: 'doctor',
      doctor_profile,
    }),
  ]) {
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'ADD_DOCTOR_OFF' });
    expect(refused.body.error).toContain('Switch it on first');
  }
  await set(true);
  expect((await invite()).status).toBeLessThan(300);
});
