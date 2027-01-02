import { randomUUID } from 'node:crypto';
import {
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  refreshMirror,
  type World,
} from '@clinic-os/db/testing';
import { createDockRouter } from '@clinic-os/dock-sdk/server';
import type { Role } from '@clinic-os/schemas';
import { TestOtpInbox } from '@clinic-os/station/auth';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serverDocks } from './docks.gen';
import { createApp } from './index';

/*
 * T-129: who may do front desk work, through the real sign-in and both databases.
 * CHANGES names every clinic route that is not a GET, the consultation's own reads and
 * the owner's figures and download. A new one fails the first test until someone
 * decides here who may use it. Admin routes have the same kind of table in admin/access.db.test.ts;
 * here every clinic role is refused on all of them.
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
  storage: createMemoryStorage(),
});

type Rule = {
  roles: readonly Role[];
  /** A doctor too, but only while the owner's switch is on. */
  doctorIfOn?: true;
};
const EVERYONE: Rule = { roles: ['owner', 'receptionist', 'nurse', 'doctor'] };
const FRONT_DESK: Rule = { roles: ['owner', 'receptionist', 'nurse'], doctorIfOn: true };
const BILLING: Rule = { roles: ['owner', 'receptionist'], doctorIfOn: true };
const DRAWER: Rule = { roles: ['owner', 'receptionist'] };
const PRESCRIBER: Rule = { roles: ['owner', 'doctor'] };
const NURSING: Rule = { roles: ['owner', 'doctor', 'nurse'] };
const LAB_RECORD: Rule = { roles: ['owner', 'doctor', 'nurse', 'lab'] };
const ALL_STAFF: Rule = { roles: ['owner', 'receptionist', 'nurse', 'doctor', 'lab'] };
const SCREENS: Rule = { roles: ['owner', 'doctor', 'receptionist'] };
const OWNER: Rule = { roles: ['owner'] };
/** No clinic role is asked: sign-in, the visitor's own pages, signed messages from Meta and the payment company. */
const NO_ROLE = 'no clinic role';

const CHANGES: Record<string, Rule | typeof NO_ROLE> = {
  // Front desk
  'POST /api/patients': FRONT_DESK,
  'POST /api/patients/:id/queue': FRONT_DESK,
  'POST /api/d/reception-queue/check-in': FRONT_DESK,
  'PATCH /api/d/reception-queue/queue/reorder': FRONT_DESK,
  'POST /api/d/reception-queue/queue/:encounterId/skip': FRONT_DESK,
  'POST /api/d/reception-queue/queue/:encounterId/cancel': FRONT_DESK,
  'PATCH /api/d/reception-queue/queue/:encounterId/fee': FRONT_DESK,
  'POST /api/d/qr-checkin/submissions/:id/candidates': FRONT_DESK,
  'POST /api/d/qr-checkin/submissions/:id/confirm': FRONT_DESK,
  'POST /api/d/qr-checkin/submissions/:id/dismiss': FRONT_DESK,
  'POST /api/d/appointments/bookings': FRONT_DESK,
  'POST /api/d/appointments/bookings/:id/check-in': FRONT_DESK,
  'PATCH /api/d/appointments/bookings/:id': FRONT_DESK,
  // A doctor sets only their own hours: several-doctors.db.test.ts.
  'PUT /api/d/appointments/hours/:doctorId': { roles: ['owner', 'doctor'] },
  // Money
  'POST /api/d/fee-tally/entries': FRONT_DESK,
  'POST /api/d/billing/invoices': BILLING,
  'POST /api/d/billing/patients/search': BILLING,
  'POST /api/d/billing/invoices/:id/payments': BILLING,
  'POST /api/d/billing/invoices/:id/refund': DRAWER,
  'POST /api/d/billing/day-close': DRAWER,
  'POST /api/d/billing/cash-outs': DRAWER,
  'POST /api/d/billing/cash-outs/:id/cancel': DRAWER,
  'POST /api/d/fee-tally/day-close': DRAWER,
  'POST /api/d/fee-tally/cash-outs': DRAWER,
  'POST /api/d/fee-tally/cash-outs/:id/cancel': DRAWER,
  'POST /api/d/billing/day-close/reopen': OWNER,
  'POST /api/d/billing/invoices/:id/write-off': OWNER,
  'POST /api/d/fee-tally/day-close/reopen': OWNER,
  // Call in, and an approved prescription. The one used here is the doctor's own patient's;
  // someone else's is tested below.
  'POST /api/d/reception-queue/queue/:encounterId/call-next': EVERYONE,
  'POST /api/d/reception-queue/print-tray/:prescriptionId/printed': EVERYONE,
  'POST /api/d/reception-queue/print-tray/:prescriptionId/whatsapp': EVERYONE,
  'POST /api/rx/:prescriptionId/share': EVERYONE,
  'POST /api/rx/:prescriptionId/pdf': PRESCRIBER,
  // Reading and clinical facts
  'POST /api/patients/search': EVERYONE,
  'POST /api/d/reception-queue/patients/search': EVERYONE,
  'POST /api/patients/:id/allergies': EVERYONE,
  'POST /api/patients/:id/consents': EVERYONE,
  'PATCH /api/patients/:id': EVERYONE,
  'DELETE /api/patients/:id': PRESCRIBER,
  'POST /api/d/vitals-panel/entries': EVERYONE,
  'POST /api/d/followup-reminders/queue/search': EVERYONE,
  'POST /api/d/followup-reminders/items': EVERYONE,
  'PATCH /api/d/followup-reminders/items/:id': EVERYONE,
  'POST /api/d/followup-reminders/items/:id/dispatch': EVERYONE,
  // Consultation: never reception
  'GET /api/owner/overview': OWNER,
  'GET /api/consult/queue': NURSING,
  'GET /api/consult/active': NURSING,
  'GET /api/consult/:encounterId': NURSING,
  'PATCH /api/consult/:encounterId/vitals': NURSING,
  'PATCH /api/consult/:encounterId/doctor': NURSING,
  'POST /api/consult/:encounterId/safety-check': NURSING,
  'PUT /api/consult/:encounterId/draft': PRESCRIBER,
  'POST /api/consult/:encounterId/approve': PRESCRIBER,
  'POST /api/d/ambient-scribe/encounters/:id/chunks': PRESCRIBER,
  'POST /api/d/ambient-scribe/encounters/:id/finish': PRESCRIBER,
  'POST /api/d/ambient-scribe/encounters/:id/sessions/:sessionId/keepalive': PRESCRIBER,
  // Only wipes a recording.
  'DELETE /api/d/ambient-scribe/encounters/:id/sessions/:sessionId': EVERYONE,
  'POST /api/d/quick-dictate/encounters/:id/dictate': PRESCRIBER,
  // Reads the last approved prescription; nothing is saved.
  'POST /api/d/quick-dictate/encounters/:id/repeat-last': EVERYONE,
  'POST /api/d/templates-formulary/templates': PRESCRIBER,
  'PUT /api/d/templates-formulary/templates/:id': PRESCRIBER,
  'DELETE /api/d/templates-formulary/templates/:id': PRESCRIBER,
  'POST /api/d/templates-formulary/templates/:id/clone': PRESCRIBER,
  'POST /api/d/templates-formulary/templates/:id/apply': PRESCRIBER,
  'POST /api/d/templates-formulary/formulary': PRESCRIBER,
  'DELETE /api/d/templates-formulary/formulary/:drugId': PRESCRIBER,
  'POST /api/d/templates-formulary/formulary/upload/preview': PRESCRIBER,
  'POST /api/d/templates-formulary/formulary/upload/confirm': PRESCRIBER,
  // Lab
  'POST /api/d/lab-lite/tests': PRESCRIBER,
  'PUT /api/d/lab-lite/tests/:id': PRESCRIBER,
  'DELETE /api/d/lab-lite/tests/:id': PRESCRIBER,
  'POST /api/d/lab-lite/orders': PRESCRIBER,
  'POST /api/d/lab-lite/orders/:id/collect': LAB_RECORD,
  'POST /api/d/lab-lite/orders/:id/review': PRESCRIBER,
  'POST /api/d/lab-lite/orders/:id/cancel': LAB_RECORD,
  'POST /api/d/lab-lite/orders/:id/results': LAB_RECORD,
  'POST /api/d/lab-lite/orders/:id/share': ALL_STAFF,
  // The waiting room screen
  'POST /api/d/tv-board/devices': SCREENS,
  'PATCH /api/d/tv-board/devices/:id': SCREENS,
  'DELETE /api/d/tv-board/devices/:id': SCREENS,
  // Sample docks that are not built yet
  'POST /api/d/abdm/items': EVERYONE,
  'POST /api/d/hello-dock/items': EVERYONE,
  'POST /api/d/patient-portal/items': EVERYONE,
  'POST /api/d/specialty-packs/items': EVERYONE,
  'POST /api/d/teleconsult/items': EVERYONE,
  // The clinic itself
  'POST /api/clinic-export': OWNER,
  'GET /api/agreement': OWNER,
  'POST /api/agreement': OWNER,
  'POST /api/agreement/email': OWNER,
  'GET /api/clinic-export/parts/:part': OWNER,
  'GET /api/clinic-export/files': OWNER,
  'GET /api/clinic-export/files/:id': OWNER,
  'PUT /api/settings': OWNER,
  'PUT /api/settings/features': OWNER,
  'PUT /api/settings/front-desk': OWNER,
  'PUT /api/settings/doctor-fees': OWNER,
  'PUT /api/settings/letterhead': PRESCRIBER,
  'POST /api/settings/logo': PRESCRIBER,
  'DELETE /api/settings/logo': PRESCRIBER,
  'POST /api/settings/signature': PRESCRIBER,
  'PUT /api/settings/my-name': ALL_STAFF,
  'POST /api/settings/staff/invite': OWNER,
  'POST /api/settings/staff/invites/:id/send': OWNER,
  'DELETE /api/settings/staff/invites/:id': OWNER,
  'PATCH /api/settings/staff/members/:id': OWNER,
  'PUT /api/settings/staff/members/:id/doctor': OWNER,
  'DELETE /api/settings/staff/members/:id': OWNER,
  'POST /api/owner/dock-requests': PRESCRIBER,
  'PATCH /api/owner/digest': OWNER,
  'POST /api/owner/autopay/approve': OWNER,
  'POST /api/owner/autopay/stop': OWNER,
  'POST /api/owner/pay': OWNER,
  'POST /api/support/reports': ALL_STAFF,
  // A person's own sign-in and clinic choice; a new clinic makes its creator the owner of that one.
  'POST /api/auth/*': NO_ROLE,
  'POST /api/auth/whatsapp-otp/send': NO_ROLE,
  'POST /api/workspaces/select': NO_ROLE,
  'POST /api/workspaces/sync-doctor-profile': NO_ROLE,
  'POST /api/onboarding/complete': NO_ROLE,
  // Visitors, Meta and the payment company
  'POST /api/public/autopay/return': NO_ROLE,
  'POST /api/public/autopay/webhook': NO_ROLE,
  'POST /api/public/book/:slug/submit': NO_ROLE,
  'POST /api/public/checkin/:slug/submit': NO_ROLE,
  'POST /api/public/contact': NO_ROLE,
  'POST /api/public/rx/:token/verify': NO_ROLE,
  'POST /api/public/whatsapp/webhook': NO_ROLE,
};

const PEOPLE = ['owner', 'receptionist', 'nurse', 'doctor', 'lab'] as const;
const REFUSALS = ['FORBIDDEN', 'role_not_allowed', 'front_desk_only'];

let w: World;
const cookies = {} as Record<Role, string>;

async function signIn(email: string): Promise<string> {
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  await post('/api/auth/email-otp/send-verification-otp', { email, type: 'sign-in' });
  const res = await post('/api/auth/sign-in/email-otp', {
    email,
    otp: inbox.take('email', email)?.otp,
  });
  expect(res.status).toBe(200);
  return res.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ');
}

async function call(cookie: string, method: string, path: string, body?: unknown) {
  const res = await app.request(
    path,
    {
      method,
      headers: {
        origin: ORIGIN,
        cookie,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    { PUBLIC_ORIGIN: 'https://public.clinicos.test' },
  );
  const text = await res.text();
  const json = res.headers.get('content-type')?.includes('json') && text;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
  return { status: res.status, body: (json ? JSON.parse(text) : {}) as Record<string, any> };
}

const as = (role: Role, method: string, path: string, body?: unknown) =>
  call(cookies[role], method, path, body);

async function addStaff(role: Role): Promise<string> {
  const id = randomUUID();
  const email = `${role}-${id}@example.test`;
  const profile = {
    registration_number: 'TEST-3',
    council: 'Test Medical Council',
    qualifications: ['MBBS'],
    specialty: null,
    signature_url: null,
  };
  await s.control`INSERT INTO users (id, email, full_name) VALUES (${id}, ${email}, 'Test Staff')`;
  await s.control`INSERT INTO clinic_memberships (clinic_id, user_id, role, doctor_profile)
                  VALUES (${w.a.clinicId}, ${id}, ${role},
                          ${role === 'doctor' ? s.control.json(profile) : null})`;
  return email;
}

const setSwitch = async (doctors: boolean) => {
  const res = await as('owner', 'PUT', '/api/settings/front-desk', { doctors });
  expect(res.status).toBe(200);
};

beforeAll(async () => {
  w = await buildWorld(s);
  for (const { manifest } of serverDocks) {
    await s.control`
      INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source, reason)
      SELECT ${w.a.clinicId}, id, true, 'override', 'test' FROM docks WHERE id = ${manifest.id}
      ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
  }
  cookies.receptionist = await signIn(await addStaff('receptionist'));
  cookies.nurse = await signIn(await addStaff('nurse'));
  cookies.lab = await signIn(await addStaff('lab'));
  cookies.owner = await signIn(`owner-${w.a.ownerId}@example.test`);
  cookies.doctor = await signIn(`doctor-${w.a.doctorId}@example.test`);
  await refreshMirror(s, w.a.clinicId);
});
afterAll(async () => {
  await s.end();
});

describe('every route that changes something', () => {
  const registered = [
    ...app.routes,
    ...serverDocks.flatMap((d) =>
      d.api
        ? createDockRouter(d.api).routes.map((r) => ({
            method: r.method,
            path: `/api/d/${d.manifest.id}${r.path}`,
          }))
        : [],
    ),
  ]
    .filter(
      (r) =>
        !['GET', 'ALL', 'HEAD'].includes(r.method) ||
        (r.method === 'GET' &&
          /^\/api\/(consult\/|clinic-export\/|agreement$|owner\/overview$)/.test(r.path)),
    )
    .map((r) => `${r.method} ${r.path}`);
  const admin = [...new Set(registered)].filter((r) => r.includes(' /api/admin/'));
  const clinic = [...new Set(registered)].filter((r) => !r.includes(' /api/admin/'));

  it('is in the table, and the table names nothing else', () => {
    expect(clinic.sort()).toEqual(Object.keys(CHANGES).sort());
    expect(admin.length).toBeGreaterThan(0);
  });

  for (const on of [false, true]) {
    it(`answers each role as decided, with the switch ${on ? 'on' : 'off'}`, async () => {
      await setSwitch(on);
      const wrong: string[] = [];
      const rules: [string, Rule][] = [
        ...Object.entries(CHANGES).filter((e): e is [string, Rule] => e[1] !== NO_ROLE),
        // Accepting an admin invitation only ever finds the signed-in person's own (T-070).
        ...admin
          .filter((route) => route !== 'POST /api/admin/access/accept')
          .map((route): [string, Rule] => [route, { roles: [] }]),
      ];
      for (const [route, rule] of rules) {
        const [method = '', path = ''] = route.split(' ');
        const url = path.replace(/:(\w+)/g, (_, name: string) =>
          name === 'prescriptionId' ? w.a.approvedPrescriptionId : randomUUID(),
        );
        const answers = await Promise.all(
          PEOPLE.map((role) => as(role, method, url, method === 'GET' ? undefined : {})),
        );
        for (const [i, role] of PEOPLE.entries()) {
          const res = answers[i];
          if (!res) throw new Error('no answer');
          const code = String(res.body.code ?? res.body.error);
          const refused = res.status === 403 && REFUSALS.includes(code);
          const allowed =
            rule.roles.includes(role) || (role === 'doctor' && on && rule.doctorIfOn === true);
          const deskWork = [FRONT_DESK, BILLING, DRAWER].includes(rule);
          const rightCode = role !== 'doctor' || on || !deskWork || code === 'front_desk_only';
          if (refused === allowed || res.status === 401 || res.status >= 500 || !rightCode) {
            wrong.push(`${role} ${route}: ${res.status} ${code}`);
          }
        }
      }
      expect(wrong).toEqual([]);
      // Every route for every role: 16 to 26 seconds alone, and each new route adds to it (L-168).
    }, 120_000);
  }
});

describe('a lab technician', () => {
  // A new page they need is added to LAB_ROUTES in index.ts and here.
  const OPEN =
    /^\/(health)?$|^\/api\/(health|me|docks|clinic\/bootstrap|auth\/.*|workspaces\/.*|onboarding\/.*|admin\/.*|public\/.*|realtime\/stream|support\/my-reports|settings(\/.*)?|d\/lab-lite.*)$/;

  it('reads nothing outside Lab and their own account', async () => {
    const paths = [
      ...app.routes,
      ...serverDocks.flatMap((d) =>
        d.api
          ? createDockRouter(d.api).routes.map((r) => ({
              method: r.method,
              path: `/api/d/${d.manifest.id}${r.path}`,
            }))
          : [],
      ),
    ]
      .filter((r) => r.method === 'GET' && !OPEN.test(r.path) && !r.path.includes('*'))
      .map((r) => r.path);
    expect(paths).toContain('/api/d/reception-queue/state');
    expect(paths).toContain('/api/patients/:id');
    const readable: string[] = [];
    for (const path of new Set(paths)) {
      const res = await as('lab', 'GET', path.replace(/:\w+/g, w.a.patientId));
      if (res.status !== 403) readable.push(`${path}: ${res.status}`);
    }
    expect(readable).toEqual([]);
    expect((await as('lab', 'GET', '/api/d/lab-lite/orders')).status).toBe(200);
  });
});

describe('a doctor with the switch off', () => {
  beforeAll(() => setSwitch(false));

  it('is told so on the front desk pages, and still reads patients and past bills', async () => {
    for (const path of [
      '/api/d/billing/summary',
      '/api/d/fee-tally/summary',
      '/api/d/appointments/schedule',
      '/api/d/qr-checkin/qr-info',
      '/api/d/qr-checkin/submissions',
    ]) {
      const res = await as('doctor', 'GET', path);
      expect([path, res.status, res.body.error]).toEqual([path, 403, 'front_desk_only']);
      expect((await as('receptionist', 'GET', path)).status).toBe(200);
    }
    const list = await as('doctor', 'GET', '/api/patients');
    expect([list.status, list.body.front_desk]).toEqual([200, false]);
    expect((await as('receptionist', 'GET', '/api/patients')).body.front_desk).toBe(true);
    const bills = `/api/d/billing/patients/${w.a.patientId}/invoices`;
    expect((await as('doctor', 'GET', bills)).status).toBe(200);
  });

  it('sees the queue and calls the next patient in', async () => {
    const queued = await as('receptionist', 'POST', `/api/patients/${w.a.patientId}/queue`, {});
    expect(queued.status).toBe(201);
    const state = await as('doctor', 'GET', '/api/d/reception-queue/state');
    expect(state.body.front_desk).toBe(false);
    const visit = String(queued.body.encounter.id);
    expect(state.body.waiting.map((x: { encounter_id: string }) => x.encounter_id)).toContain(
      visit,
    );
    const path = `/api/d/reception-queue/queue/${visit}/call-next`;
    expect((await as('doctor', 'POST', path, {})).status).toBe(200);
  });

  it('adds a missing allergy, and can neither change nor remove one', async () => {
    await s.patient`UPDATE patients SET allergies = ${s.patient.json([
      { substance: 'Penicillin', reaction: 'Rash', severity: 'severe' },
    ])} WHERE id = ${w.a.patientId}`;
    const path = `/api/patients/${w.a.patientId}/allergies`;
    const added = await as('doctor', 'POST', path, { substance: ' Sulfa ' });
    expect(added.status).toBe(201);
    // Already there: the reaction and severity on record stay.
    const again = await as('doctor', 'POST', path, { substance: 'penicillin', severity: 'mild' });
    expect([again.status, again.body.added]).toEqual([200, false]);
    const [row] = await s.patient`SELECT allergies FROM patients WHERE id = ${w.a.patientId}`;
    expect(row?.allergies).toEqual([
      { substance: 'Penicillin', reaction: 'Rash', severity: 'severe' },
      { substance: 'Sulfa', reaction: null, severity: null },
    ]);
    expect((await as('doctor', 'POST', path, { substance: ' ' })).status).toBe(400);

    // Another clinic's patient is not found, and stays as it was.
    const other = `/api/patients/${w.b.patientId}/allergies`;
    expect((await as('doctor', 'POST', other, { substance: 'Sulfa' })).status).toBe(404);
    const [b] = await s.patient`SELECT allergies FROM patients WHERE id = ${w.b.patientId}`;
    expect(b?.allergies).toEqual([]);

    const audit = await s.patient`
      SELECT actor_user_id, entity_id, metadata FROM audit_logs
       WHERE clinic_id = ${w.a.clinicId} AND action = 'patient.allergy_added'`;
    expect(audit).toEqual([
      { actor_user_id: w.a.doctorId, entity_id: w.a.patientId, metadata: {} },
    ]);
  });

  it('prints and sends only their own patients’ prescriptions; the front desk sends all', async () => {
    const other = await signIn(await addStaff('doctor'));
    const rx = w.a.approvedPrescriptionId;
    const pdf = { pdfBase64: Buffer.from('%PDF-1.4 test').toString('base64') };
    const routes: [string, unknown][] = [
      [`/api/rx/${rx}/share`, pdf],
      [`/api/d/reception-queue/print-tray/${rx}/whatsapp`, {}],
      [`/api/d/reception-queue/print-tray/${rx}/printed`, {}],
    ];
    const tray = async (cookie: string) => {
      const state = await call(cookie, 'GET', '/api/d/reception-queue/state');
      return state.body.print_tray.map((x: { prescription_id: string }) => x.prescription_id);
    };
    const maySend = async (cookie: string) =>
      (await call(cookie, 'GET', `/api/patients/${w.a.patientId}`)).body.prescriptions[0].may_send;

    await s.patient`DELETE FROM dk_reception_queue_print_tray WHERE prescription_id = ${rx}`;
    expect([await tray(other), await tray(cookies.doctor)]).toEqual([[], [rx]]);
    expect([await maySend(other), await maySend(cookies.doctor)]).toEqual([false, true]);
    // Saving the PDF follows the same rule, and the front desk can't save one (T-134).
    const store = `/api/rx/${rx}/pdf`;
    const refusedPdf = await call(other, 'POST', store, pdf);
    expect([refusedPdf.status, refusedPdf.body.code]).toEqual([403, 'front_desk_only']);
    expect((await as('receptionist', 'POST', store, pdf)).status).toBe(403);
    expect((await as('doctor', 'POST', store, pdf)).status).toBeLessThan(300);
    for (const [path, body] of routes) {
      const refused = await call(other, 'POST', path, body);
      expect(refused.status).toBe(403);
      expect(refused.body.code ?? refused.body.error).toBe('front_desk_only');
      for (const role of PEOPLE) {
        const expected = role !== 'lab';
        expect([path, role, (await as(role, 'POST', path, body)).status < 300]).toEqual([
          path,
          role,
          expected,
        ]);
      }
    }

    await setSwitch(true);
    for (const [path, body] of routes) {
      expect((await call(other, 'POST', path, body)).status).toBeLessThan(300);
    }
    await setSwitch(false);
  });
});

describe('a visit’s doctor', () => {
  it('is chosen by name from the clinic’s doctors, and is never the person at the desk', async () => {
    const people = await s.control<{ id: string; name: string }[]>`
      SELECT u.id, u.full_name AS name FROM users u JOIN clinic_memberships m ON m.user_id = u.id
       WHERE m.clinic_id = ${w.a.clinicId} AND m.active AND m.role = 'doctor'
       ORDER BY u.full_name, u.id`;
    const state = await as('receptionist', 'GET', '/api/d/reception-queue/state');
    // The owner has no registration of their own here, so they see no patients.
    expect(state.body.doctors).toEqual(people.map((p) => ({ ...p, fee_inr: null })));
    expect(people.map((p) => p.id)).toContain(w.a.doctorId);

    const me = (await as('receptionist', 'GET', '/api/me')).body.user.id as string;
    const queue = `/api/patients/${w.a.patientId}/queue`;
    for (const doctor_id of [me, w.a.ownerId, w.b.doctorId]) {
      expect((await as('receptionist', 'POST', queue, { doctor_id })).status).toBe(400);
      const checkIn = await as('receptionist', 'POST', '/api/d/reception-queue/check-in', {
        patient_id: w.a.patientId,
        doctor_id,
        consent: { ambient_recording: null, whatsapp_rx: null },
      });
      expect([checkIn.status, checkIn.body.error]).toEqual([400, 'unknown_doctor']);
    }

    const added = await as('receptionist', 'POST', queue, {});
    const call = `/api/d/reception-queue/queue/${added.body.encounter.id}/call-next`;
    const refused = await as('receptionist', 'POST', call, { doctor_id: me });
    expect([refused.status, refused.body.error]).toEqual([400, 'unknown_doctor']);
    // Two doctors work here, so the desk has to say which one.
    expect(people.length).toBeGreaterThan(1);
    const open = await as('receptionist', 'POST', call, {});
    expect([open.status, open.body.error]).toEqual([409, 'choose_doctor']);
    const called = await as('receptionist', 'POST', call, { doctor_id: w.a.doctorId });
    expect([called.status, called.body.doctor_id]).toEqual([200, w.a.doctorId]);
  });
});

describe('opening the consultation without naming a visit', () => {
  it('gives a doctor their own patient, never the one in another doctor’s cabin', async () => {
    const other = await signIn(await addStaff('doctor'));
    const otherId = (await call(other, 'GET', '/api/me')).body.user.id as string;
    // Everyone else is out of the way, so only these two visits can be opened.
    await s.patient`UPDATE encounters SET status = 'cancelled' WHERE clinic_id = ${w.a.clinicId}`;
    const visit = async (doctorId: string) => {
      const added = await as('receptionist', 'POST', `/api/patients/${w.a.patientId}/queue`, {
        doctor_id: doctorId,
      });
      return added.body.encounter.id as string;
    };
    const opened = async (cookie: string) =>
      (await call(cookie, 'GET', '/api/consult/active')).body.workspace?.encounter.id ?? null;

    const theirs = await visit(w.a.doctorId);
    const called = await as(
      'receptionist',
      'POST',
      `/api/d/reception-queue/queue/${theirs}/call-next`,
      {},
    );
    expect(called.status).toBe(200);
    expect([await opened(cookies.doctor), await opened(other)]).toEqual([theirs, null]);

    // Still waiting, even if their own: nobody is opened who was not called in (T-143).
    const own = await visit(otherId);
    expect([await opened(cookies.doctor), await opened(other)]).toEqual([theirs, null]);
    const queue = (await call(other, 'GET', '/api/consult/queue')).body.items as {
      encounter_id: string;
      with_another_doctor: boolean;
    }[];
    const mine = (id: string) => queue.find((q) => q.encounter_id === id)?.with_another_doctor;
    expect([mine(own), mine(theirs)]).toEqual([false, true]);
    await call(other, 'POST', `/api/d/reception-queue/queue/${own}/call-next`, {});
    expect(await opened(other)).toBe(own);
  });
});

describe('the owner’s switch', () => {
  it('is off for a clinic that never touched it, and changes one clinic only', async () => {
    const ownerB = await signIn(`owner-${w.b.ownerId}@example.test`);
    expect((await call(ownerB, 'GET', '/api/settings')).body.doctors_front_desk).toBe(false);
    await setSwitch(true);
    expect((await as('doctor', 'GET', '/api/settings')).body.doctors_front_desk).toBe(true);
    expect((await call(ownerB, 'GET', '/api/settings')).body.doctors_front_desk).toBe(false);
    const doctorB = await signIn(`doctor-${w.b.doctorId}@example.test`);
    expect((await call(doctorB, 'POST', '/api/patients', {})).body.code).toBe('front_desk_only');
    await setSwitch(false);
  });

  it('writes the activity log once for each change', async () => {
    const rows = () => s.patient<{ metadata: Record<string, string> }[]>`
      SELECT metadata FROM audit_logs
       WHERE clinic_id = ${w.a.clinicId} AND action = 'clinic.feature_setting_changed'
       ORDER BY occurred_at DESC`;
    await setSwitch(false);
    const before = (await rows()).length;
    await setSwitch(true);
    await setSwitch(true);
    const after = await rows();
    expect(after).toHaveLength(before + 1);
    expect(after[0]?.metadata).toEqual({
      feature: 'clinic',
      setting: 'doctors_front_desk',
      old: 'false',
      new: 'true',
    });
    await setSwitch(false);
  });
});
