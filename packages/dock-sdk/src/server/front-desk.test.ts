import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { requireFrontDesk, worksFrontDesk, type ClinicRead } from './front-desk';
import type { DockEnv } from './hono';

const ids = { clinicId: 'c1', userId: 'u1' };
const stored =
  (rows: { on: boolean }[]): ClinicRead =>
  (fn) =>
    fn({ execute: () => Promise.resolve(rows) } as never);
const unreadable: ClinicRead = () => Promise.reject(new Error('database is away'));

describe('worksFrontDesk', () => {
  it('asks the clinic only about a doctor, and an unreadable switch means no', async () => {
    for (const role of ['owner', 'receptionist', 'nurse'] as const) {
      expect(await worksFrontDesk({ ...ids, role }, unreadable)).toBe(true);
    }
    const doctor = { ...ids, role: 'doctor' as const };
    expect(await worksFrontDesk(doctor, stored([{ on: true }]))).toBe(true);
    expect(await worksFrontDesk(doctor, stored([{ on: false }]))).toBe(false);
    expect(await worksFrontDesk(doctor, stored([]))).toBe(false);
    expect(await worksFrontDesk(doctor, unreadable)).toBe(false);
    expect(await worksFrontDesk({ ...ids, role: undefined }, stored([{ on: true }]))).toBe(false);
  });
});

it('requireFrontDesk answers 403 front_desk_only to a doctor when the switch cannot be read', async () => {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('clinic', ids);
    c.set('role', 'doctor');
    c.set('clinicDb', { withClinic: () => Promise.reject(new Error('database is away')) });
    await next();
  });
  app.post('/', requireFrontDesk('owner', 'doctor'), (c) => c.json({ ok: true }));
  const res = await app.request('/', { method: 'POST' });
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: 'front_desk_only' });
});
