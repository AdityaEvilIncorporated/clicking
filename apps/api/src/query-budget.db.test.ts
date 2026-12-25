import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import {
  buildWorld,
  CONTROL_APP_URL,
  CONTROL_AUTH_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
  type ClinicWorld,
  type World,
} from '@clinic-os/db/testing';
import { createMemoryRealtime } from '@clinic-os/station/realtime';
import { createMemoryStorage } from '@clinic-os/station/storage';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from './index';
import { createSharedObjects } from './node-dbs';

/*
 * Every database statement of a call is counted, BEGIN and COMMIT too (T-117). A screen that needs
 * more than its limit here gets slow in a busy hour on the small server. Raise a limit only on
 * purpose, and look at the statements first: SHOW_STATEMENTS=1.
 *
 * The second half is about what our own server shares between calls (node-dbs.ts): connections and
 * sign-in objects, and never anything about a person or a clinic.
 */
const { statements } = vi.hoisted(() => ({ statements: [] as string[] }));
vi.mock('@clinic-os/db/client', async (original) => {
  const real = await original<typeof import('@clinic-os/db/client')>();
  return {
    ...real,
    createDb: (...args: Parameters<typeof real.createDb>) => {
      const handle = real.createDb(...args);
      (handle.sql.options as { debug: unknown }).debug = (_: number, text: string) => {
        // Several statements can travel in one message. Each one counts.
        for (const one of text
          .replace(/\s+/g, ' ')
          .trim()
          .split(/; (?=SELECT|INSERT)/)) {
          statements.push(one);
        }
      };
      return handle;
    },
  };
});

const SECRET = 'test-only-secret-not-used-anywhere-else-0123456789';
const ORIGIN = 'http://localhost:5173';
const s = openStack();
const options = {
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
};
const shared = createSharedObjects();
/** As on Workers, and as on our own server. */
const apps = { 'one call': createApp(options), shared: createApp({ ...options, shared }) };
let w: World;

async function signIn(userId: string): Promise<string> {
  const token = randomBytes(24).toString('hex');
  await s.control`INSERT INTO sessions (user_id, token, expires_at)
                  VALUES (${userId}, ${token}, now() + interval '1 day')`;
  const signature = createHmac('sha256', SECRET).update(token).digest('base64');
  return `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
}

/** Opens the recording gate through the real trigger, with a made-up test result. */
async function openGate(c: ClinicWorld) {
  await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                  VALUES (${c.clinicId}, 'ambient-scribe', true, 'override')
                  ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
  const [run] = await s.control`
    INSERT INTO scribe_eval_runs (clinic_id, dataset, provider, ai_mode, cases, tp, fp, fn,
                                  predicted_rows, hallucinated_rows, pipeline_version, report_sha256)
    VALUES (${c.clinicId}, 'owner_clips', 'vertex', 'vertex_mumbai', 30, 60, 1, 2, 61, 0, 'test',
            ${'0'.repeat(64)}) RETURNING id`;
  await s.control`UPDATE clinic_scribe_settings SET live = true, eval_run_id = ${run?.id as string}
                   WHERE clinic_id = ${c.clinicId}`;
}

beforeAll(async () => {
  w = await buildWorld(s);
  await openGate(w.a);
  await openGate(w.b);
});
afterAll(async () => {
  await shared.close();
  await s.end();
});

/** The most statements a call may send. */
const LIMITS = {
  // T-116 added four for a doctor only: the front desk switch, read in the patient database. It
  // replaces the doctor's whole call to /api/settings.
  docks: 11,
  'consult queue': 10,
  // T-129 added one: the doctors' names, sent together with the session's reads.
  'reception queue': 18,
  consultation: 27,
  'audio piece': 32,
  keepalive: 25,
};

describe.each(Object.entries(apps))('database statements per call, objects for %s', (_, app) => {
  it('stays inside the limit of each common call', async () => {
    const cookie = await signIn(w.a.doctorId);
    const id = w.a.encounterId;
    const recording = `/api/d/ambient-scribe/encounters/${id}`;
    const session = randomUUID();
    const call = async (path: string, init: RequestInit = {}) => {
      const from = statements.length;
      const res = await app.request(path, {
        ...init,
        headers: { origin: ORIGIN, cookie, 'x-clinic-id': w.a.clinicId, ...init.headers },
      });
      expect(res.status, `${path}: ${await res.text()}`).toBeLessThan(300);
      return statements.slice(from);
    };
    const piece = (seq: number) =>
      call(`${recording}/chunks`, {
        method: 'POST',
        headers: {
          'content-type': 'audio/webm',
          'x-scribe-session': session,
          'x-scribe-seq': String(seq),
        },
        body: new TextEncoder().encode('made-up audio'.repeat(10)),
      });
    // The first call also fills the short-lived provider settings, and brings the mirror up to date.
    await call('/api/consult/queue');
    await piece(0);

    const used: Record<keyof typeof LIMITS, string[]> = {
      docks: await call('/api/docks'),
      'consult queue': await call('/api/consult/queue'),
      'reception queue': await call('/api/d/reception-queue/state'),
      consultation: await call(`/api/consult/${id}`),
      'audio piece': await piece(1),
      keepalive: await call(`${recording}/sessions/${session}/keepalive`, { method: 'POST' }),
    };
    if (process.env.SHOW_STATEMENTS) {
      for (const [name, list] of Object.entries(used)) {
        process.stdout.write(`${name}: ${list.length}\n  ${list.join('\n  ')}\n`);
      }
    }
    for (const [name, list] of Object.entries(used)) {
      expect(list.length, name).toBeGreaterThan(0);
      expect(list.length, `${name}:\n${list.join('\n')}`).toBeLessThanOrEqual(
        LIMITS[name as keyof typeof LIMITS],
      );
      // Read once per call: the session, the route, and the features with their usage.
      for (const once of [/from "sessions"/, /clinic_patient_route/, /AS override_source/]) {
        expect(list.filter((x) => once.test(x)).length, `${name} ${once}`).toBeLessThanOrEqual(1);
      }
      expect(list.filter((x) => x.includes('pg_type'))).toEqual([]);
    }
  });

  const as = (cookie: string, clinicId: string) => ({
    headers: { origin: ORIGIN, cookie, 'x-clinic-id': clinicId },
  });

  it('refuses a removed member and a feature that was switched off in the very next call', async () => {
    const cookie = await signIn(w.a.doctorId);
    const { clinicId } = w.a;
    const ask = async (path: string) => (await app.request(path, as(cookie, clinicId))).status;
    const dock = (on: boolean) =>
      s.control`UPDATE clinic_dock_overrides SET enabled = ${on}
                 WHERE clinic_id = ${clinicId} AND dock_id = 'ambient-scribe'`;
    const member = (on: boolean) =>
      s.control`UPDATE clinic_memberships SET active = ${on}
                 WHERE clinic_id = ${clinicId} AND user_id = ${w.a.doctorId}`;
    expect(await ask('/api/d/ambient-scribe')).toBe(200);
    await dock(false);
    expect(await ask('/api/d/ambient-scribe')).toBe(403);
    await dock(true);
    expect(await ask('/api/d/ambient-scribe')).toBe(200);
    expect(await ask('/api/consult/queue')).toBe(200);
    await member(false);
    try {
      expect(await ask('/api/consult/queue')).toBe(403);
      expect(await ask('/api/d/ambient-scribe')).toBe(401);
    } finally {
      await member(true);
    }
    expect(await ask('/api/consult/queue')).toBe(200);
    await s.control`DELETE FROM sessions WHERE user_id = ${w.a.doctorId}`;
    expect(await ask('/api/consult/queue')).toBe(401);
  });

  it('keeps clinics apart when their calls run at the same time', async () => {
    const people = await Promise.all(
      [w.a, w.b].map(async (c) => ({ c, cookie: await signIn(c.doctorId) })),
    );
    const checks = Array.from({ length: 40 }, async (_x, i) => {
      const { c, cookie } = people[i % 2] as (typeof people)[number];
      const other = i % 2 ? w.a : w.b;
      const me = await app.request('/api/me', as(cookie, c.clinicId));
      expect(await me.json()).toMatchObject({ user: { id: c.doctorId } });
      const own = await app.request(`/api/consult/${c.encounterId}`, as(cookie, c.clinicId));
      expect(own.status).toBe(200);
      const text = await own.text();
      expect(text).toContain(c.patientId);
      expect(text).not.toContain(other.patientId);
      const queue = await app.request('/api/consult/queue', as(cookie, c.clinicId));
      expect(await queue.text()).not.toContain(other.encounterId);
      // Another clinic's visit: from our own clinic, and by naming theirs.
      for (const clinicId of [c.clinicId, other.clinicId]) {
        const foreign = await app.request(
          `/api/consult/${other.encounterId}`,
          as(cookie, clinicId),
        );
        expect([403, 404]).toContain(foreign.status);
      }
      const nobody = await app.request('/api/consult/queue', as('', c.clinicId));
      expect(nobody.status).toBe(401);
    });
    await Promise.all(checks);
  });

  it('refuses voice with 503, and still serves other calls, when the recording gate is unreadable', async () => {
    const cookie = await signIn(w.a.doctorId);
    await s.control`REVOKE SELECT ON clinic_scribe_settings FROM clinic_app`;
    try {
      const res = await app.request(
        `/api/d/ambient-scribe/encounters/${w.a.encounterId}/sessions/${randomUUID()}/keepalive`,
        { method: 'POST', ...as(cookie, w.a.clinicId) },
      );
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'gate_unavailable' });
      expect((await app.request('/api/docks', as(cookie, w.a.clinicId))).status).toBe(200);
    } finally {
      await s.control`GRANT SELECT ON clinic_scribe_settings TO clinic_app`;
    }
  });
});
