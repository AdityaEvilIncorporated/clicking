import {
  createDockRouter,
  createStaticEntitlements,
  type DockEnv,
} from '@clinic-os/dock-sdk/server';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { api } from '../api';
import {
  buildShareUrl,
  CreateOrderInputSchema,
  formatPaise,
  rupeesToPaise,
  SHARE_MESSAGE,
  sniffReportType,
} from '../api/schemas';

type Role = 'owner' | 'doctor' | 'nurse' | 'receptionist' | 'lab';
const ID = '00000000-0000-4000-8000-0000000000aa';
const ctx = {
  userId: '00000000-0000-4000-8000-00000000f001',
  clinicId: '00000000-0000-4000-8000-00000000f0c1',
};

function appWith(role: Role | null, enabled = ['lab-lite']) {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    if (role) {
      c.set('clinic', ctx);
      c.set('role', role);
    }
    await next();
  });
  app.route('/api/d/lab-lite', createDockRouter(api, createStaticEntitlements({ enabled })));
  return app;
}
const send = (role: Role, method: string, path: string, body: unknown = {}) =>
  appWith(role).request(`/api/d/lab-lite${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
  });

function resultForm(bytes: Uint8Array<ArrayBuffer>, name: string, type: string): FormData {
  const form = new FormData();
  form.set('data', JSON.stringify({ base_version: 0, values: [] }));
  form.set('file', new File([bytes], name, { type }));
  return form;
}
const upload = (form: FormData) =>
  appWith('nurse').request(`/api/d/lab-lite/orders/${ID}/results`, { method: 'POST', body: form });
const ascii = (s: string) => new Uint8Array(new TextEncoder().encode(s));

describe('lab-lite api access', () => {
  it('is 403 without the dock and 401 without a clinic', async () => {
    const off = await appWith('owner', []).request('/api/d/lab-lite');
    expect(off.status).toBe(403);
    expect(await off.json()).toEqual({ error: 'dock_not_enabled', dock: 'lab-lite' });
    expect((await appWith(null).request('/api/d/lab-lite')).status).toBe(401);
    expect((await appWith('owner').request('/api/d/lab-lite')).status).toBe(200);
  });

  it('only owners and doctors order tests or edit the test list', async () => {
    for (const role of ['nurse', 'receptionist', 'lab'] as const) {
      for (const [method, path] of [
        ['POST', '/orders'],
        ['POST', `/orders/${ID}/review`],
        ['GET', '/visits'],
        ['POST', '/tests'],
        ['PUT', `/tests/${ID}`],
        ['DELETE', `/tests/${ID}`],
      ] as const) {
        const res = await send(role, method, path);
        expect([role, method, path, res.status]).toEqual([role, method, path, 403]);
      }
    }
    // Allowed roles get past the role check to the body check.
    for (const role of ['owner', 'doctor'] as const) {
      expect((await send(role, 'POST', '/orders')).status).toBe(400);
      expect((await send(role, 'POST', '/tests')).status).toBe(400);
    }
  });

  it('lab technicians can collect, record results, cancel, share and open reports', async () => {
    expect((await send('lab', 'POST', `/orders/${ID}/collect`)).status).not.toBe(403);
    expect((await send('lab', 'POST', `/orders/${ID}/results`)).status).not.toBe(403);
    expect((await send('lab', 'POST', `/orders/${ID}/cancel`)).status).not.toBe(403);
    expect((await send('lab', 'GET', `/orders/${ID}/files/${ID}`)).status).not.toBe(403);
    expect((await send('lab', 'POST', `/orders/${ID}/share`)).status).not.toBe(403);
  });

  it('receptionists cannot collect, enter, cancel or open reports', async () => {
    for (const [method, path] of [
      ['POST', `/orders/${ID}/collect`],
      ['POST', `/orders/${ID}/results`],
      ['POST', `/orders/${ID}/cancel`],
      ['GET', `/orders/${ID}/files/${ID}`],
    ] as const) {
      expect((await send('receptionist', method, path)).status).toBe(403);
    }
  });

  it('refuses bad ids and a cancel without a reason', async () => {
    expect((await send('nurse', 'POST', '/orders/nope/collect')).status).toBe(400);
    const res = await send('nurse', 'POST', `/orders/${ID}/cancel`, { reason: '  ' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'reason_required' });
  });
});

describe('report upload', () => {
  it('reads the type from the first bytes only', () => {
    expect(sniffReportType(ascii('%PDF-1.7'))).toBe('application/pdf');
    expect(sniffReportType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(
      'image/png',
    );
    expect(sniffReportType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffReportType(ascii('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffReportType(ascii(' %PDF-1.7'))).toBeNull();
    expect(sniffReportType(new Uint8Array())).toBeNull();
  });

  it('refuses SVG and HTML even when they claim to be a PNG or PDF', async () => {
    for (const [body, name, type] of [
      ['<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'a.svg', 'image/svg+xml'],
      ['<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'a.png', 'image/png'],
      ['<html></html>', 'a.pdf', 'application/pdf'],
    ] as const) {
      const res = await upload(resultForm(ascii(body), name, type));
      expect(res.status).toBe(415);
      expect(await res.json()).toEqual({ error: 'file_type_not_allowed' });
    }
  });

  it('refuses a file over 5 MB', async () => {
    const big = new Uint8Array(5 * 1024 * 1024 + 1);
    big.set(ascii('%PDF-'));
    const res = await upload(resultForm(big, 'a.pdf', 'application/pdf'));
    expect(res.status).toBe(413);
  });

  it('says so when no file storage is set up', async () => {
    const res = await upload(resultForm(ascii('%PDF-1.7'), 'a.pdf', 'application/pdf'));
    expect(res.status).toBe(503);
  });

  it('refuses a form without readable data', async () => {
    const form = new FormData();
    form.set('data', '{not json');
    expect((await upload(form)).status).toBe(400);
  });
});

describe('helpers', () => {
  it('builds a WhatsApp link that holds only the phone and the fixed message', () => {
    const url = new URL(buildShareUrl('+919000000001'));
    expect(url.origin + url.pathname).toBe('https://wa.me/919000000001');
    expect([...url.searchParams]).toEqual([['text', SHARE_MESSAGE]]);
  });

  it('keeps money in whole paise', () => {
    expect(rupeesToPaise('250')).toBe(25_000);
    expect(rupeesToPaise('19.99')).toBe(1_999);
    expect(rupeesToPaise('250.5')).toBe(25_050);
    for (const bad of ['', '-1', '1.234', '1e3', 'abc', '999999'])
      expect(rupeesToPaise(bad)).toBeNull();
    expect(formatPaise(25_050)).toBe('₹250.50');
    expect(formatPaise(25_000)).toBe('₹250');
  });

  it('needs at least one test and no repeats', () => {
    const base = { encounter_id: ID };
    expect(CreateOrderInputSchema.safeParse(base).success).toBe(false);
    expect(CreateOrderInputSchema.safeParse({ ...base, test_ids: [ID, ID] }).success).toBe(false);
    expect(CreateOrderInputSchema.safeParse({ ...base, other_tests: ['Test X'] }).success).toBe(
      true,
    );
    expect(
      CreateOrderInputSchema.safeParse({
        ...base,
        other_tests: ['Test X'],
        fulfillment: 'outside',
      }).success,
    ).toBe(true);
    expect(
      CreateOrderInputSchema.safeParse({
        ...base,
        other_tests: ['Test X'],
        fulfillment: 'home',
      }).success,
    ).toBe(false);
  });
});
