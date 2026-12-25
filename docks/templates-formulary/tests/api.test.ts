import {
  createDockRouter,
  createStaticEntitlements,
  type DockEnv,
} from '@clinic-os/dock-sdk/server';
import { missingForApproval, RxDraftSchema } from '@clinic-os/schemas';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { api } from '../api';
import {
  formatDurationShort,
  formatMedicationSummary,
  formatTemplateSummary,
  TemplateCreateInputSchema,
  TemplateMedicationSchema,
  TemplateUpdateInputSchema,
  templateToRxDraft,
} from '../api/schemas';

const CLINIC = '00000000-0000-4000-8000-0000000000a1';
const USER = '00000000-0000-4000-8000-0000000000d1';

function makeApp(
  enabled: string[],
  role: 'owner' | 'doctor' | 'nurse' | 'receptionist' | null = 'doctor',
) {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    if (role !== null) {
      c.set('clinic', { clinicId: CLINIC, userId: USER });
      c.set('role', role);
    }
    await next();
  });
  app.route(
    '/api/d/templates-formulary',
    createDockRouter(api, createStaticEntitlements({ enabled })),
  );
  return app;
}

describe('templates-formulary schemas and clinical safety', () => {
  it('keeps unspoken medication fields strictly null and never invents doses', () => {
    const parsed = TemplateMedicationSchema.parse({ brand: 'Dolo 650' });
    expect(parsed).toEqual({
      brand: 'Dolo 650',
      generic_salt: null,
      dose: null,
      frequency: null,
      duration: null,
      route: null,
      instructions: null,
    });

    const draft = templateToRxDraft({
      chief_complaints: ['Fever'],
      diagnosis: ['Viral Fever'],
      advice: ['Hydration'],
      medications: [parsed],
      follow_up: { after_days: 3, condition: 'If fever persists' },
    });

    expect(() => RxDraftSchema.parse(draft)).not.toThrow();
    expect(draft.medications[0]?.dose).toBeNull();
    expect(draft.medications[0]?.frequency).toBeNull();
    expect(draft.medications[0]?.duration).toBeNull();
    expect(draft.medications[0]?.generic_salt).toBeNull();
    expect(draft.medications[0]?.source_quote).toBeNull();
    expect(draft.medications[0]?.confidence).toBeNull();

    // Missing fields remain flagged by missingForApproval until resolved by the doctor.
    expect(missingForApproval(draft).map((m) => m.field)).toEqual([
      'dose',
      'frequency',
      'duration',
    ]);
  });

  it('rejects a medication with neither brand nor generic_salt', () => {
    const res = TemplateMedicationSchema.safeParse({ dose: '1 tablet' });
    expect(res.success).toBe(false);
  });

  it('rejects empty update payloads and invalid frequencies', () => {
    expect(TemplateUpdateInputSchema.safeParse({}).success).toBe(false);
    expect(
      TemplateCreateInputSchema.safeParse({
        name: 'Bad Proto',
        medications: [{ brand: 'Test Drug', frequency: 'INVALID_FREQ' }],
      }).success,
    ).toBe(false);
  });

  it('formats durations and concise card summaries without fabricating missing values', () => {
    expect(formatDurationShort({ value: 5, unit: 'days' })).toBe('5d');
    expect(formatDurationShort({ value: 2, unit: 'weeks' })).toBe('2w');
    expect(formatDurationShort({ value: 1, unit: 'months' })).toBe('1m');
    expect(formatDurationShort('CONTINUE')).toBe('Continue');
    expect(formatDurationShort(null)).toBeNull();

    expect(
      formatMedicationSummary({
        brand: 'Dolo 650',
        generic_salt: null,
        dose: null,
        frequency: '1-1-1',
        duration: { value: 5, unit: 'days' },
        route: null,
        instructions: null,
      }),
    ).toBe('Dolo 650 (1-1-1 · 5d)');

    expect(
      formatMedicationSummary({
        brand: 'Mucaine Gel',
        generic_salt: null,
        dose: null,
        frequency: null,
        duration: null,
        route: null,
        instructions: null,
      }),
    ).toBe('Mucaine Gel');

    expect(formatTemplateSummary({ medications: [], advice: [] })).toBe('No medicines added yet');
  });
});

describe('templates-formulary API gating and validation', () => {
  it('returns 401 without session context', async () => {
    const res = await makeApp(['templates-formulary'], null).request('/api/d/templates-formulary');
    expect(res.status).toBe(401);
  });

  it('returns 403 when the dock is disabled for the clinic', async () => {
    const res = await makeApp([], 'doctor').request('/api/d/templates-formulary');
    expect(res.status).toBe(403);
  });

  it('returns 200 on health route when enabled and enforces role and input validation', async () => {
    const doc = makeApp(['templates-formulary'], 'doctor');
    const res = await doc.request('/api/d/templates-formulary');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ dock: 'templates-formulary', ok: true });

    expect((await doc.request('/api/d/templates-formulary/templates/not-a-uuid')).status).toBe(400);
    expect(
      (
        await doc.request('/api/d/templates-formulary/templates', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: '' }),
        })
      ).status,
    ).toBe(400);

    // Receptionist cannot mutate templates or upload medicines.
    const rec = makeApp(['templates-formulary'], 'receptionist');
    expect(
      (
        await rec.request('/api/d/templates-formulary/templates', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'Should fail' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (await rec.request('/api/d/templates-formulary/formulary/upload/sample?format=csv')).status,
    ).toBe(403);

    // Doctor can download sample CSV and XLSX without a DB call.
    const sampleCsv = await doc.request(
      '/api/d/templates-formulary/formulary/upload/sample?format=csv',
    );
    expect(sampleCsv.status).toBe(200);
    expect(await sampleCsv.text()).toContain('name,salt,strength,form');
    expect(
      (await doc.request('/api/d/templates-formulary/formulary/upload/sample?format=xlsx')).status,
    ).toBe(200);

    // Invalid confirm payload rejected before touching DB.
    expect(
      (
        await doc.request('/api/d/templates-formulary/formulary/upload/confirm', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ doctor_ids: [], items: [] }),
        })
      ).status,
    ).toBe(400);
  });
});
