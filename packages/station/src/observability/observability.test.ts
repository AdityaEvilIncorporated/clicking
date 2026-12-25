import { SUPPORT_REF_PATTERN } from '@clinic-os/schemas';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  classifyError,
  createSupportRef,
  handleUnexpectedError,
  isRouteTemplate,
  safeErrors,
  safeFields,
  safeLog,
} from './index';

const CLINIC = '00000000-0000-4000-8000-0000000000a1';

afterEach(() => vi.restoreAllMocks());

function captureLogs() {
  const lines: { level: string; [k: string]: unknown }[] = [];
  for (const level of ['warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((line: string) => {
      lines.push(JSON.parse(line) as (typeof lines)[number]);
    });
  }
  return lines;
}

describe('safe logger (T-080)', () => {
  it('keeps the allowed fields and drops everything else', () => {
    const allowed = {
      code: 'DATABASE_ERROR',
      support_ref: 'ERR-0A1B2C3D',
      route: '/api/patients/:id',
      clinic_id: CLINIC,
      status: 500,
      duration_ms: 12,
    };
    const extra = { message: 'Made Up', err: new Error('Made Up'), phone: '+919000000001' };
    expect(safeFields({ ...allowed, ...extra })).toEqual(allowed);
  });

  it('drops an allowed field that holds something else', () => {
    expect(
      safeFields({
        code: 'Made Up',
        support_ref: '+919000000001',
        route: '/api/patients?q=made',
        clinic_id: 'Made Up',
        status: 919000000001,
        duration_ms: -1,
      }),
    ).toEqual({});
  });

  it('tells a route template from a requested address', () => {
    for (const ok of ['/', '/api/*', '/api/patients/:id/queue', '/api/d/fee-tally/v1/day'])
      expect(isRouteTemplate(ok), ok).toBe(true);
    for (const bad of [
      `/api/patients/${CLINIC}`,
      '/api/public/rx/Q2x9ZmFrZVRva2Vu/meta',
      '/api/patients/9000000001',
      '/api/patients?q=made',
      '/api/made up',
      'api',
    ])
      expect(isRouteTemplate(bad), bad).toBe(false);
  });

  it('writes one JSON line', () => {
    const lines = captureLogs();
    safeLog('warn', { code: 'SWEEPER_DEFERRED' });
    safeLog('error', { code: 'SWEEPER_AUDIO_LATE', count: 2 });
    safeLog('error', { code: 'SWEEPER_AUDIO_LATE', count: 9000000001 }); // could be a phone number
    expect(lines).toEqual([
      { level: 'warn', code: 'SWEEPER_DEFERRED' },
      { level: 'error', code: 'SWEEPER_AUDIO_LATE', count: 2 },
      { level: 'error', code: 'SWEEPER_AUDIO_LATE' },
    ]);
  });
});

describe('error boundary (T-080)', () => {
  it('makes readable, changing support references', () => {
    const refs = new Set(Array.from({ length: 200 }, createSupportRef));
    expect(refs.size).toBe(200);
    for (const ref of refs) expect(ref).toMatch(SUPPORT_REF_PATTERN);
  });

  it('sorts errors by type', () => {
    const wrap = (code: string) =>
      new Error('x', { cause: Object.assign(new Error('y'), { code }) });
    expect(classifyError(wrap('23505'))).toBe('DATABASE_ERROR');
    expect(classifyError(wrap('57P01'))).toBe('DATABASE_UNAVAILABLE');
    expect(classifyError(wrap('ECONNREFUSED'))).toBe('DATABASE_UNAVAILABLE');
    expect(classifyError(Object.assign(new Error('x'), { query: '', params: [] }))).toBe(
      'DATABASE_ERROR',
    );
    for (const other of [new Error('x'), wrap('OTHER'), 'text', null, undefined])
      expect(classifyError(other)).toBe('INTERNAL_ERROR');
  });

  function build() {
    const app = new Hono();
    app.use('*', safeErrors());
    app.onError(handleUnexpectedError);
    app.get('/crash/:id', () => {
      throw new Error('Made Up');
    });
    app.get('/odd', () => {
      throw 'Made Up';
    });
    app.get('/limited', () => {
      throw new HTTPException(429, { message: 'Made Up' });
    });
    app.get('/handled', (c) =>
      c.json({ ok: false, code: 'DB_NOT_CONFIGURED', error: 'Kept as it was' }, 503),
    );
    app.get('/own-shape', (c) => c.json({ error: 'gate_failed' }, 503));
    app.get('/fine', (c) => c.json({ ok: true }));
    app.get('/refused', (c) => c.json({ error: 'not_found' }, 404));
    return app;
  }

  it('answers and logs a crash with a code and the same reference', async () => {
    const lines = captureLogs();
    for (const [path, route] of [
      ['/crash/made-up', '/crash/:id'],
      ['/odd', '/odd'],
    ] as const) {
      const res = await build().request(path);
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(text).not.toContain('Made Up');
      const body = JSON.parse(text) as { support_ref: string };
      expect(body).toMatchObject({
        ok: false,
        error: 'Unexpected server error',
        code: 'INTERNAL_ERROR',
      });
      expect(lines.at(-1)).toEqual({
        level: 'error',
        code: 'INTERNAL_ERROR',
        support_ref: body.support_ref,
        route,
        status: 500,
        duration_ms: expect.any(Number) as number,
      });
    }
    expect(lines).toHaveLength(2);
  });

  it('keeps the status of a deliberate HTTP error but not its text', async () => {
    const lines = captureLogs();
    const res = await build().request('/limited');
    expect(res.status).toBe(429);
    expect(await res.text()).not.toContain('Made Up');
    expect(lines).toMatchObject([{ level: 'warn', code: 'RATE_LIMITED', status: 429 }]);
  });

  it('adds a reference to a handled 5xx reply and keeps its fields', async () => {
    const lines = captureLogs();
    const res = await build().request('/handled');
    expect(res.status).toBe(503);
    const body = (await res.json()) as { support_ref: string };
    expect(body).toMatchObject({ ok: false, code: 'DB_NOT_CONFIGURED', error: 'Kept as it was' });
    expect(lines).toMatchObject([{ code: 'DB_NOT_CONFIGURED', support_ref: body.support_ref }]);
  });

  it('puts the reference in the header when the reply has its own shape', async () => {
    const lines = captureLogs();
    const res = await build().request('/own-shape');
    expect(await res.json()).toEqual({ error: 'gate_failed' });
    expect(lines).toMatchObject([
      { code: 'INTERNAL_ERROR', support_ref: res.headers.get('x-support-ref') },
    ]);
  });

  it('leaves other replies alone and logs nothing', async () => {
    const lines = captureLogs();
    expect(await (await build().request('/fine')).json()).toEqual({ ok: true });
    expect(await (await build().request('/refused')).json()).toEqual({ error: 'not_found' });
    expect(lines).toEqual([]);
  });
});
