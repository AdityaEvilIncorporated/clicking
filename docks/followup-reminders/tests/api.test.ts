import {
  collectSubscribers,
  createDockRouter,
  createStaticEntitlements,
  type ClinicTxRunner,
  type DockEnv,
} from '@clinic-os/dock-sdk/server';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import {
  createFollowupRemindersApi,
  createFollowupRemindersSubscriptions,
  ingestRxApprovedEvent,
  subscriptions,
} from '../api';
import {
  addDaysToIsoDate,
  buildReminderMessage,
  CreateReminderInputSchema,
  DateStringSchema,
  daysOverdue,
  DispatchReminderInputSchema,
  extractFollowUpReason,
  FollowupOutcomeSchema,
  maskPhoneNumber,
  resolveFollowUpDueDate,
  todayIstDate,
  UpdateReminderInputSchema,
} from '../api/schemas';
import { manifest } from '../manifest';

const CLINIC_ID = '00000000-0000-4000-8000-00000000f0c1';
const USER_ID = '00000000-0000-4000-8000-00000000f001';
const PATIENT_ID = '00000000-0000-4000-8000-00000000f011';
const ENCOUNTER_ID = '00000000-0000-4000-8000-00000000f021';
const RX_ID = '00000000-0000-4000-8000-00000000f031';
const REMINDER_ID = '00000000-0000-4000-8000-00000000f041';

const DEVANAGARI_RE = /[\u0900-\u097F]/;
const LATIN_RE = /[A-Za-z]/;

function makeFakeClinicDb(handler: (sqlText: string, params: unknown[]) => unknown[]): {
  runner: ClinicTxRunner;
  queries: Array<{ text: string; params: unknown[] }>;
} {
  const queries: Array<{ text: string; params: unknown[] }> = [];
  const runner: ClinicTxRunner = {
    async withClinic(_ctx, fn) {
      const tx = {
        async execute(query: { queryChunks?: unknown[] }) {
          const chunks = query.queryChunks ?? [];
          let text = '';
          const params: unknown[] = [];
          for (const chunk of chunks) {
            if (typeof chunk === 'object' && chunk !== null && 'value' in chunk) {
              const val = (chunk as { value: unknown }).value;
              if (Array.isArray(val)) {
                text += val.join('');
              } else {
                params.push(val);
              }
            } else {
              params.push(chunk);
            }
          }
          queries.push({ text, params });
          return handler(text, params);
        },
      };
      return fn(tx as unknown as Parameters<typeof fn>[0]);
    },
  };
  return { runner, queries };
}

function makeApp(options: {
  enabled?: string[];
  signedIn?: boolean;
  role?: 'owner' | 'doctor' | 'receptionist' | 'nurse';
  clinicDb?: ClinicTxRunner;
}) {
  const entitlements = createStaticEntitlements({
    enabled: options.enabled ?? ['followup-reminders'],
  });
  const dockApi = createFollowupRemindersApi({
    now: () => new Date('2026-12-21T06:00:00Z'),
    clinicDisplayName: 'Asha Clinic',
  });

  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    if (options.signedIn !== false) {
      c.set('clinic', { clinicId: CLINIC_ID, userId: USER_ID });
      c.set('role', options.role ?? 'receptionist');
    }
    if (options.clinicDb) {
      c.set('clinicDb', options.clinicDb);
    }
    await next();
  });
  app.route('/api/d/followup-reminders', createDockRouter(dockApi, entitlements));
  return { app, entitlements };
}

function makeReminderRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: REMINDER_ID,
    clinic_id: CLINIC_ID,
    patient_id: PATIENT_ID,
    patient_name: 'Synthetic Patient',
    patient_phone: '+919876543210',
    encounter_id: ENCOUNTER_ID,
    prescription_id: RX_ID,
    due_date: '2026-12-21',
    language: 'en',
    status: 'pending',
    channel: 'wa_me',
    consent_granted: true,
    sent_at: null,
    sent_by: null,
    created_at: '2026-12-20T05:00:00.000Z',
    ...overrides,
  };
}

describe('followup-reminders schemas & pure helpers', () => {
  it('computes IST dates and calendar offsets accurately', () => {
    expect(todayIstDate(new Date('2026-12-20T19:00:00Z'))).toBe('2026-12-21');
    expect(addDaysToIsoDate('2026-12-28', 5)).toBe('2027-01-02');
    expect(DateStringSchema.safeParse('2026-02-30').success).toBe(false);
    expect(DateStringSchema.safeParse('2026-12-21').success).toBe(true);
    expect(maskPhoneNumber('+919876543210')).toBe('•••• 3210');
  });

  it('extracts follow-up dates from structured_rx without inventing missing dates', () => {
    expect(
      resolveFollowUpDueDate(
        { follow_up: { after_days: 7, condition: 'fever' } },
        '2026-12-20T19:00:00Z',
      ),
    ).toBe('2026-12-28');
    expect(
      resolveFollowUpDueDate({ follow_up: { due_date: '2026-12-30' } }, '2026-12-21T00:00:00Z'),
    ).toBe('2026-12-30');
    expect(
      resolveFollowUpDueDate(
        { follow_up: { after_days: null, condition: 'if worse' } },
        '2026-12-21T00:00:00Z',
      ),
    ).toBeNull();
    expect(resolveFollowUpDueDate({ follow_up: null }, '2026-12-21T00:00:00Z')).toBeNull();
    expect(resolveFollowUpDueDate({}, '2026-12-21T00:00:00Z')).toBeNull();
  });

  it('builds strictly single-language, non-clinical reminder messages (AGENTS A2)', () => {
    const en = buildReminderMessage({
      language: 'en',
      dueDate: '2026-12-28',
      clinicName: 'Asha Clinic',
    });
    expect(en).toContain('28-12-2026');
    expect(en).toContain('Asha Clinic');
    expect(DEVANAGARI_RE.test(en)).toBe(false);

    const hiFromLatinClinic = buildReminderMessage({
      language: 'hi',
      dueDate: '2026-12-28',
      clinicName: 'Asha Clinic',
    });
    expect(hiFromLatinClinic).toContain('28-12-2026');
    expect(DEVANAGARI_RE.test(hiFromLatinClinic)).toBe(true);
    expect(LATIN_RE.test(hiFromLatinClinic)).toBe(false);

    const hiFromDevanagariClinic = buildReminderMessage({
      language: 'hi',
      dueDate: '2026-12-28',
      clinicName: 'आशा क्लिनिक',
    });
    expect(hiFromDevanagariClinic).toContain('आशा क्लिनिक');
    expect(LATIN_RE.test(hiFromDevanagariClinic)).toBe(false);
  });

  it('validates create, dispatch, and patch schemas strictly', () => {
    expect(
      CreateReminderInputSchema.safeParse({ patient_id: 'bad', due_date: '2026-12-21' }).success,
    ).toBe(false);
    expect(DispatchReminderInputSchema.safeParse({ mode: 'sms' }).success).toBe(false);
    expect(UpdateReminderInputSchema.safeParse({}).success).toBe(false);
    expect(UpdateReminderInputSchema.safeParse({ status: 'completed' }).success).toBe(true);
  });

  it('registers the rx.approved Port 1 subscription matching manifest.events.consumes', () => {
    const subs = collectSubscribers([{ manifest, subscriptions }]);
    expect(subs.map((s) => `${s.dockId}:${s.type}`)).toEqual(['followup-reminders:rx.approved']);
  });
});

describe('followup-reminders API gating, consent gate, and zero-PII audit logs', () => {
  it('blocks disabled clinics (403) and unauthenticated callers (401)', async () => {
    const disabled = makeApp({ enabled: [] }).app;
    const res = await disabled.request('/api/d/followup-reminders');
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'dock_not_enabled', dock: 'followup-reminders' });

    const unauth = makeApp({ signedIn: false }).app;
    expect((await unauth.request('/api/d/followup-reminders')).status).toBe(401);
  });

  it('validates root, query params, and bodies', async () => {
    const { app } = makeApp({});
    expect(await (await app.request('/api/d/followup-reminders')).json()).toEqual({
      dock: 'followup-reminders',
      ok: true,
    });
    expect((await app.request('/api/d/followup-reminders/queue?filter=bogus')).status).toBe(400);
    expect((await app.request('/api/d/followup-reminders/queue?patient_id=nope')).status).toBe(400);
    expect(
      (
        await app.request('/api/d/followup-reminders/items', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ due_date: '2026-12-21' }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request('/api/d/followup-reminders/items/not-a-uuid/dispatch', {
          method: 'POST',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request('/api/d/followup-reminders/items/not-a-uuid', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ status: 'completed' }),
        })
      ).status,
    ).toBe(400);
  });

  it('enforces whatsapp_rx consent gate for auto/meta_cloud while permitting explicit wa.me link', async () => {
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { runner, queries } = makeFakeClinicDb((text) => {
      if (text.includes('UPDATE dk_followup_reminders_items')) {
        return [{ id: REMINDER_ID }];
      }
      if (text.includes('FROM dk_followup_reminders_items i')) {
        return [makeReminderRow({ consent_granted: false })];
      }
      return [];
    });

    const { app } = makeApp({ clinicDb: runner });

    // auto blocked when consent missing
    const autoRes = await app.request(`/api/d/followup-reminders/items/${REMINDER_ID}/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'auto' }),
    });
    expect(autoRes.status).toBe(403);
    expect(await autoRes.json()).toEqual({ error: 'whatsapp_consent_required' });
    expect(queries.some((q) => q.text.includes('app.whatsapp_add'))).toBe(false);

    // meta_cloud blocked when consent missing
    const metaRes = await app.request(`/api/d/followup-reminders/items/${REMINDER_ID}/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'meta_cloud' }),
    });
    expect(metaRes.status).toBe(403);
    expect(queries.some((q) => q.text.includes('app.whatsapp_add'))).toBe(false);

    // Explicit manual wa_me link allowed and writes zero-PII audit log
    const waRes = await app.request(`/api/d/followup-reminders/items/${REMINDER_ID}/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'wa_me', language: 'hi' }),
    });
    expect(waRes.status).toBe(200);
    const body = (await waRes.json()) as {
      ok: boolean;
      channel: string;
      language: string;
      message_preview: string;
      wa_me_url: string;
    };
    expect(body.ok).toBe(true);
    expect(body.channel).toBe('wa_me');
    expect(body.language).toBe('hi');
    expect(LATIN_RE.test(body.message_preview)).toBe(false);
    expect(body.wa_me_url.startsWith('https://wa.me/919876543210?text=')).toBe(true);
    expect(queries.some((q) => q.text.includes('app.whatsapp_add'))).toBe(false);

    const auditQuery = queries.find((q) => q.text.includes('INSERT INTO audit_logs'));
    expect(auditQuery).toBeDefined();
    const auditSerialized = JSON.stringify(auditQuery?.params ?? []);
    expect(auditSerialized).not.toContain('Synthetic Patient');
    expect(auditSerialized).not.toContain('9876543210');
    expect(auditSerialized).not.toContain(body.message_preview);
    expect(consoleSpy).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it('hands the message to the sender when consent is granted and handles rx.approved ingestion', async () => {
    const { runner, queries } = makeFakeClinicDb((text) => {
      if (text.includes('app.whatsapp_add')) {
        return [{ outcome: 'ok', message_id: REMINDER_ID, clinic_name: 'Asha Clinic' }];
      }
      if (text.includes('FROM whatsapp_messages')) {
        const due = String(makeReminderRow().due_date);
        return [
          { entity_id: REMINDER_ID, status: 'waiting', reason: null, details: { date: due } },
        ];
      }
      if (text.includes('FROM dk_followup_reminders_items i')) {
        return [makeReminderRow({ consent_granted: true })];
      }
      return [];
    });

    const { app } = makeApp({ clinicDb: runner });
    const res = await app.request(`/api/d/followup-reminders/items/${REMINDER_ID}/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'auto', language: 'en' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { channel: string; item: { delivery: unknown } };
    expect(body.channel).toBe('meta_cloud');
    expect(body.item.delivery).toEqual({ state: 'waiting', reason: null });
    expect(queries.filter((q) => q.text.includes('app.whatsapp_add'))).toHaveLength(1);

    // Verify subscription factory invokes clinic tx runner with clinic_id & approved_by
    const { runner: subDb } = makeFakeClinicDb((text) => {
      if (text.includes('FROM prescriptions')) {
        return [
          {
            id: RX_ID,
            encounter_id: ENCOUNTER_ID,
            structured_rx: { follow_up: { after_days: 5 } },
            approved_at: '2026-12-21T06:00:00Z',
            created_at: '2026-12-21T06:00:00Z',
          },
        ];
      }
      if (text.includes('FROM app.latest_consent')) {
        return [{ granted: true, language: 'hi' }];
      }
      if (text.includes('INSERT INTO dk_followup_reminders_items')) {
        return [{ id: REMINDER_ID, inserted: true }];
      }
      return [];
    });
    const calls: Array<[string, string]> = [];
    const runTx = <T>(
      clinicId: string,
      actorUserId: string,
      fn: (tx: Parameters<typeof ingestRxApprovedEvent>[0]) => Promise<T>,
    ): Promise<T> => {
      calls.push([clinicId, actorUserId]);
      return subDb.withClinic({ clinicId, userId: actorUserId }, fn);
    };
    const wired = createFollowupRemindersSubscriptions(runTx);
    await wired['rx.approved']?.({
      id: '00000000-0000-4000-8000-00000000f099',
      clinic_id: CLINIC_ID,
      type: 'rx.approved',
      version: 1,
      idempotency_key: 'rx.approved:test:v1',
      occurred_at: '2026-12-21T06:00:00Z',
      payload: {
        prescription_id: RX_ID,
        encounter_id: ENCOUNTER_ID,
        patient_id: PATIENT_ID,
        prescription_version: 1,
        approved_by: USER_ID,
      },
    });
    expect(calls).toEqual([[CLINIC_ID, USER_ID]]);
  });

  it('computes overdue days, validates outcomes/reasons, reopens rescheduled sent reminders, and keeps reasons out of messages and audit logs', async () => {
    expect(daysOverdue('2026-12-18', '2026-12-21')).toBe(3);
    expect(daysOverdue('2026-12-21', '2026-12-21')).toBe(0);
    expect(daysOverdue('2026-12-25', '2026-12-21')).toBe(0);
    expect(extractFollowUpReason({ follow_up: { condition: '  Fever review  ' } })).toBe(
      'Fever review',
    );
    expect(extractFollowUpReason({ follow_up: { condition: '' } })).toBeNull();
    expect(FollowupOutcomeSchema.safeParse('no_answer').success).toBe(true);
    expect(FollowupOutcomeSchema.safeParse('invalid').success).toBe(false);
    expect(UpdateReminderInputSchema.safeParse({ outcome: 'will_visit' }).success).toBe(true);
    expect(UpdateReminderInputSchema.safeParse({ reason: 'Sugar check' }).success).toBe(true);
    expect(
      CreateReminderInputSchema.safeParse({
        patient_id: PATIENT_ID,
        due_date: '2026-12-28',
        reason: 'BP recheck',
      }).success,
    ).toBe(true);

    // Reminder message never leaks internal reason.
    const msg = buildReminderMessage({
      language: 'en',
      dueDate: '2026-12-28',
      clinicName: 'Asha Clinic',
    });
    expect(msg).not.toContain('BP recheck');

    // Rescheduling a sent item reopens it to pending with outcome 'rescheduled' and never logs reason.
    const { runner, queries } = makeFakeClinicDb((text) => {
      if (text.includes('UPDATE dk_followup_reminders_items')) return [];
      if (text.includes('INSERT INTO audit_logs')) return [];
      if (text.includes('FROM whatsapp_messages')) return [];
      if (text.includes('FROM dk_followup_reminders_items i')) {
        return [makeReminderRow({ status: 'sent', due_date: '2026-12-20', reason: 'Secret note' })];
      }
      return [];
    });
    const { app } = makeApp({ clinicDb: runner });
    const res = await app.request(`/api/d/followup-reminders/items/${REMINDER_ID}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ due_date: '2026-12-29', reason: 'Private clinical note' }),
    });
    expect(res.status).toBe(200);
    const updateQuery = queries.find((q) => q.text.includes('UPDATE dk_followup_reminders_items'));
    expect(updateQuery?.params).toContain('pending');
    expect(updateQuery?.params).toContain('rescheduled');
    const auditQuery = queries.find((q) => q.text.includes('INSERT INTO audit_logs'));
    expect(JSON.stringify(auditQuery?.params ?? [])).not.toContain('Private clinical note');
    expect(JSON.stringify(auditQuery?.params ?? [])).toContain('rescheduled');

    // Logging a call outcome bumps contact_attempts.
    const outcomeRes = await app.request(`/api/d/followup-reminders/items/${REMINDER_ID}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outcome: 'no_answer' }),
    });
    expect(outcomeRes.status).toBe(200);
    const outcomeUpdate = queries
      .filter((q) => q.text.includes('UPDATE dk_followup_reminders_items'))
      .at(-1);
    expect(outcomeUpdate?.params).toContain(true);
    expect(outcomeUpdate?.params).toContain('no_answer');

    // Re-dispatching an already-sent item via wa_me works and returns delivery metadata.
    const { runner: sentRunner } = makeFakeClinicDb((text) => {
      if (text.includes('UPDATE dk_followup_reminders_items')) return [{ id: REMINDER_ID }];
      if (text.includes('FROM whatsapp_messages')) {
        return [
          { entity_id: REMINDER_ID, status: 'sent', reason: null, details: { date: '2026-12-20' } },
        ];
      }
      if (text.includes('FROM dk_followup_reminders_items i')) {
        return [makeReminderRow({ status: 'sent', due_date: '2026-12-20', contact_attempts: 2 })];
      }
      return [];
    });
    const { app: sentApp } = makeApp({ clinicDb: sentRunner });
    const resendRes = await sentApp.request(
      `/api/d/followup-reminders/items/${REMINDER_ID}/dispatch`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'wa_me', language: 'en' }),
      },
    );
    expect(resendRes.status).toBe(200);
    const resendBody = (await resendRes.json()) as {
      ok: boolean;
      channel: string;
      item: { delivery: { state: string } | null };
    };
    expect(resendBody.ok).toBe(true);
    expect(resendBody.channel).toBe('wa_me');
    expect(resendBody.item.delivery).toEqual({ state: 'sent', reason: null });

    // GET /queue?filter=overdue returns tracking KPIs and days_overdue.
    const { runner: queueRunner } = makeFakeClinicDb((text) => {
      if (text.includes('AS returned_30d')) {
        return [
          {
            due: 1,
            overdue: 1,
            upcoming: 0,
            sent: 1,
            skipped: 0,
            all: 2,
            due_today: 0,
            awaiting_return: 0,
            returned_30d: 1,
            total_due_30d: 2,
          },
        ];
      }
      if (text.includes('FROM dk_followup_reminders_items i')) {
        return [makeReminderRow({ status: 'sent', due_date: '2026-12-18' })];
      }
      return [];
    });
    const { app: queueApp } = makeApp({
      clinicDb: queueRunner,
    });
    const overdueRes = await queueApp.request('/api/d/followup-reminders/queue?filter=overdue');
    expect(overdueRes.status).toBe(200);
    const overdueBody = (await overdueRes.json()) as {
      tracking: { overdue: number; return_rate_pct: number | null };
      items: Array<{ days_overdue: number }>;
    };
    expect(overdueBody.tracking.overdue).toBe(1);
    expect(overdueBody.tracking.return_rate_pct).toBe(50);
    expect(overdueBody.items[0]?.days_overdue).toBe(3);
  });
});
