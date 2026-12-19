import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_URL, buildWorld, ownerSql, type World } from '@clinic-os/db/testing';

/*
 * T-015: postgres.js over Workers TCP sockets keeps the RLS contract (D-012, D-014).
 * Starts the test-only probe Worker (test/probe) in workerd via `wrangler dev`, pointed at the
 * throwaway clinic_os_test database as clinic_app, and checks withClinic inside the Worker.
 */
const apiDir = fileURLToPath(new URL('..', import.meta.url));
const PORT = 8799;
const base = `http://127.0.0.1:${PORT}`;
const owner = ownerSql();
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
  w = await buildWorld(owner);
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
      `DATABASE_URL:${APP_URL}`,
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
  await owner.end();
});

interface ProbeResult {
  ownClinicIds: string[];
  ownCount: number;
  foreignCount: number;
  otherClinicCount: number;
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
    expect(r.foreignCount).toBe(0);
    // Not a member of clinic b: nothing, rather than b's rows.
    expect(r.otherClinicCount).toBe(0);
    // SET LOCAL died with each transaction on the same connection.
    expect(r.afterCount).toBe(0);
    expect(r.clinicSettingAfter ?? '').toBe('');
  });

  it('the other clinic sees only its own rows through the same Worker', async () => {
    const r = await probe({
      user: w.b.doctorId,
      clinic: w.b.clinicId,
      otherClinic: w.a.clinicId,
      foreignPatient: w.a.patientId,
    });
    expect(r.ownClinicIds).toEqual([w.b.clinicId]);
    expect(r.foreignCount).toBe(0);
    expect(r.otherClinicCount).toBe(0);
  });

  it('the real API app on workerd: dock routes use a per-request clinic_app connection', async () => {
    const as = (userId: string, clinicId: string) => ({
      headers: { 'x-test-user': userId, 'x-test-clinic': clinicId },
    });
    const listA = await fetch(`${base}/app/api/docks`, as(w.a.ownerId, w.a.clinicId));
    expect(listA.status).toBe(200);
    expect(((await listA.json()) as { enabled: string[] }).enabled).toEqual([]);
    expect(
      (await fetch(`${base}/app/api/d/hello-dock`, as(w.a.ownerId, w.a.clinicId))).status,
    ).toBe(403);
    await owner`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                VALUES (${w.a.clinicId}, 'hello-dock', true, 'override')`;
    const listOn = await fetch(`${base}/app/api/docks`, as(w.a.ownerId, w.a.clinicId));
    expect(((await listOn.json()) as { enabled: string[] }).enabled).toEqual(['hello-dock']);
    expect(
      (await fetch(`${base}/app/api/d/hello-dock`, as(w.a.ownerId, w.a.clinicId))).status,
    ).toBe(200);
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
