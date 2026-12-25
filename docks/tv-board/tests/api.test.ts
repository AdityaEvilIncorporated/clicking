import {
  createDockRouter,
  createStaticEntitlements,
  type ClinicTxRunner,
  type DockEnv,
} from '@clinic-os/dock-sdk/server';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { api } from '../api';
import { formatTvToken, generateDeviceCode } from '../api/schemas';

const ctx = {
  userId: '00000000-0000-4000-8000-00000000f001',
  clinicId: '00000000-0000-4000-8000-00000000f0c1',
};

function fakeRunner(rows: Record<string, unknown>[], logSql?: string[]): ClinicTxRunner {
  return {
    async withClinic(_ctx, fn) {
      const tx = {
        async execute(query: unknown) {
          if (logSql && query && typeof query === 'object' && 'queryChunks' in query) {
            logSql.push(JSON.stringify((query as { queryChunks: unknown[] }).queryChunks));
          }
          return rows;
        },
      } as unknown as Parameters<Parameters<ClinicTxRunner['withClinic']>[1]>[0];
      return fn(tx);
    },
  };
}

function appWith(
  enabled: string[],
  options?: {
    signedIn?: boolean;
    role?: 'owner' | 'doctor' | 'receptionist' | 'nurse';
    runner?: ClinicTxRunner;
  },
) {
  const app = new Hono<DockEnv>();
  const signedIn = options?.signedIn ?? true;
  app.use('*', async (c, next) => {
    if (signedIn) {
      c.set('clinic', ctx);
      c.set('role', options?.role ?? 'owner');
    }
    if (options?.runner) {
      c.set('clinicDb', options.runner);
    }
    await next();
  });
  app.route('/api/d/tv-board', createDockRouter(api, createStaticEntitlements({ enabled })));
  return app;
}

describe('tv-board api', () => {
  it('is blocked (403) for a clinic without the dock', async () => {
    const res = await appWith([]).request('/api/d/tv-board');
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'dock_not_enabled', dock: 'tv-board' });
  });

  it('is 401 without a signed-in clinic', async () => {
    expect(
      (await appWith(['tv-board'], { signedIn: false }).request('/api/d/tv-board')).status,
    ).toBe(401);
  });

  it('answers when the dock is enabled', async () => {
    const res = await appWith(['tv-board']).request('/api/d/tv-board');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ dock: 'tv-board', ok: true });
  });

  it('generates non-guessable clinic-scoped device codes and formats tokens', () => {
    const code1 = generateDeviceCode(ctx.clinicId);
    const code2 = generateDeviceCode(ctx.clinicId);
    expect(code1).toMatch(/^tv-0000000000004000800000000000f0c1-[a-f0-9]{12}$/);
    expect(code2).not.toBe(code1);
    expect(formatTvToken('a', 14)).toBe('A-14');
    expect(formatTvToken('A', 4)).toBe('A-04');
  });

  it('forbids nurses from pairing or revoking TV devices, allows GET /devices', async () => {
    const runner = fakeRunner([]);
    const nurseApp = appWith(['tv-board'], { role: 'nurse', runner });
    expect((await nurseApp.request('/api/d/tv-board/devices')).status).toBe(200);
    expect(
      (
        await nurseApp.request('/api/d/tv-board/devices', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ label: 'Hall TV' }),
        })
      ).status,
    ).toBe(403);
  });

  it('pairs, updates, and revokes a TV device and validates UUIDs', async () => {
    const sampleRow = {
      id: '00000000-0000-4000-8000-000000001234',
      device_code: 'tv-000000000000400080000000000000c1-abcdef123456',
      label: 'Lobby TV',
      cabin_label: 'Cabin 1',
      clinic_name: 'Arogya Care Clinic',
      clinic_slug: 'arogya-care-clinic',
      doctor_display: 'Dr. Ananya Sharma',
      show_patient_name: false,
      show_qr_footer: true,
      last_seen_at: null,
      created_at: '2026-12-21T10:00:00.000Z',
    };
    const queries: string[] = [];
    const runner = fakeRunner([sampleRow], queries);
    const app = appWith(['tv-board'], { role: 'receptionist', runner });

    const created = await app.request('/api/d/tv-board/devices', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        label: 'Lobby TV',
        cabinLabel: 'Cabin 1',
        clinicName: 'Arogya Care Clinic',
        clinicSlug: 'arogya-care-clinic',
      }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      ok: boolean;
      device: { publicUrl: string | null; showPatientName: boolean };
    };
    expect(createdBody.ok).toBe(true);
    // Without the public site's address there is none to show, never the staff app's (T-141).
    expect(createdBody.device.publicUrl).toBeNull();
    for (const [origin, url] of [
      ['https://public.example.test/', `https://public.example.test/p/tv/${sampleRow.device_code}`],
      ['http://public.example.test', null],
    ]) {
      const env = { PUBLIC_ORIGIN: origin };
      const list = await app.request('https://app.example.test/api/d/tv-board/devices', {}, env);
      const { devices } = (await list.json()) as { devices: { publicUrl: string | null }[] };
      expect(devices.map((d) => d.publicUrl)).toEqual([url]);
    }
    expect(createdBody.device.showPatientName).toBe(false);

    const badPatch = await app.request('/api/d/tv-board/devices/not-a-uuid', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ showPatientName: true }),
    });
    expect(badPatch.status).toBe(400);

    const okPatch = await app.request(`/api/d/tv-board/devices/${sampleRow.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ showPatientName: true }),
    });
    expect(okPatch.status).toBe(200);

    const okDelete = await app.request(`/api/d/tv-board/devices/${sampleRow.id}`, {
      method: 'DELETE',
    });
    expect(okDelete.status).toBe(200);
    expect(await okDelete.json()).toEqual({ ok: true, deletedId: sampleRow.id });
    expect(queries.some((q) => q.includes('tv_board.device_paired'))).toBe(true);
    expect(queries.some((q) => q.includes('tv_board.device_updated'))).toBe(true);
    expect(queries.some((q) => q.includes('tv_board.device_revoked'))).toBe(true);
  });
});
