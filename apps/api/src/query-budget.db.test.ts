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

/*
 * PAUSED WORK (T-117): the limits are not set yet, so this only counts. See .collab/reports/T-117.md.
 *
 * Every database statement of a call is counted, BEGIN and COMMIT too (T-117). A screen that needs
 * more than its limit here gets slow in a busy hour on the small server. Raise a limit only on
 * purpose: read the statements that the failing test prints first.
 */
const { statements } = vi.hoisted(() => ({ statements: [] as string[] }));
vi.mock('@clinic-os/db/client', async (original) => {
  const real = await original<typeof import('@clinic-os/db/client')>();
  return {
    ...real,
    createDb: (...args: Parameters<typeof real.createDb>) => {
      const handle = real.createDb(...args);
      (handle.sql.options as { debug: unknown }).debug = (_: number, text: string) => {
        statements.push(text.replace(/\s+/g, ' ').trim());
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
const app = createApp(options);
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
});
afterAll(() => s.end());

describe('database statements per call', () => {
  it('counts the statements of each common call (limits still to be set)', async () => {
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

    const used: Record<string, string[]> = {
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
    for (const list of Object.values(used)) expect(list.length).toBeGreaterThan(0);
  });
});
