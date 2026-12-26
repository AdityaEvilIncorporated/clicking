import {
  checkMeter,
  clinicSettings,
  clinicTx,
  defineDockApi,
  publish,
  requireRole,
  sql,
  type DockApi,
  type DockEnv,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import { addMessage, latestDeliveries } from '@clinic-os/station/messaging';
import type { Context } from 'hono';
import { manifest, settings, type LabLiteSettings } from '../manifest';
import {
  buildShareUrl,
  CancelOrderInputSchema,
  CreateOrderInputSchema,
  FILE_EXTENSION,
  MAX_FILE_BYTES,
  SaveResultsInputSchema,
  SaveTestInputSchema,
  ShareInputSchema,
  sniffReportType,
  UuidParamSchema,
  type LabOrderDetail,
  type LabOrderItem,
  type LabOrderSummary,
  type LabPermissions,
  type LabResultVersion,
  type LabTest,
  type LabVisit,
  type OrderFulfillment,
  type OrderStatus,
  type ReportFileType,
} from './schemas';

/*
 * Mounted at /api/d/lab-lite/* behind requireDock() by the station. The routes in readableWhenOff
 * also answer while the dock is off: they show one patient's old orders and results, and add nothing
 * but the history line that a report file was opened.
 *
 * - Step order and result versions are enforced by the database (db/migrations/0001_init.sql).
 *   The checks here only turn a refused step into a clear answer.
 * - Nothing here reads, compares or grades a result. "abnormal" is stored as staff ticked it.
 * - Audit rows hold codes and counts only: no names, tests, values or typed reasons.
 */

type Role = 'owner' | 'doctor' | 'nurse' | 'receptionist' | 'lab';
const ALL: Role[] = ['owner', 'doctor', 'nurse', 'receptionist', 'lab'];
const ORDER_ROLES: Role[] = ['owner', 'doctor'];
const RECORD_ROLES: Role[] = ['owner', 'doctor', 'nurse', 'lab'];

function permissionsFor(role: string | undefined): LabPermissions {
  const isIn = (roles: Role[]) => roles.includes(role as Role);
  return {
    order: isIn(ORDER_ROLES),
    edit_tests: isIn(ORDER_ROLES),
    record: isIn(RECORD_ROLES),
    cancel: isIn(RECORD_ROLES),
    share: isIn(ALL),
    see_results: isIn(RECORD_ROLES),
  };
}

type Tx = Parameters<Parameters<typeof clinicTx>[1]>[0];
type Row<T> = T & Record<string, unknown>;

/** The form's other fields and boundaries around a 5 MB file. */
const FORM_OVERHEAD_BYTES = 256 * 1024;

const jsonBody = (c: Context<DockEnv>): Promise<unknown> => c.req.json().catch(() => null);

/** requireDock() has already refused a request without a clinic. */
function clinicOf(c: Context<DockEnv>) {
  const ctx = c.get('clinic');
  if (!ctx) throw new Error('lab-lite: no clinic context');
  return ctx;
}

function hasCode(err: unknown, code: string): boolean {
  for (let e = err, depth = 0; e && depth < 4; depth += 1) {
    if ((e as { code?: unknown }).code === code) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

async function audit(
  tx: Tx,
  c: Context<DockEnv>,
  action: string,
  entity: 'lab_order' | 'lab_test',
  id: string,
  metadata: Record<string, string | number | boolean> = {},
): Promise<void> {
  const ctx = clinicOf(c);
  await tx.execute(sql`
    INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
    VALUES (${ctx.clinicId}::uuid, ${ctx.userId}::uuid, ${action}, ${entity}, ${id}::uuid,
            ${JSON.stringify(metadata)}::text::jsonb)`);
}

/** Tells other docks, in the same transaction as the change. Ids only. */
async function announce(
  tx: Tx,
  c: Context<DockEnv>,
  type: 'lab.ordered' | 'lab.resulted' | 'lab.shared',
  order: Pick<LockedOrder, 'id' | 'patient_id' | 'encounter_id'>,
  version: number,
): Promise<void> {
  await publish(tx, {
    clinic_id: clinicOf(c).clinicId,
    type,
    version: 1,
    idempotency_key: `lab-lite:${order.id}:${type}:${version}`,
    payload: {
      order_id: order.id,
      patient_id: order.patient_id,
      encounter_id: order.encounter_id,
    },
  });
}

const SUMMARY_COLUMNS = sql`
  o.id, o.order_number, o.patient_id, p.full_name AS patient_name, p.age_years AS patient_age,
  p.sex AS patient_sex, o.encounter_id, o.fulfillment, o.status,
  o.ordered_at::text AS ordered_at,
  ARRAY(SELECT i.test_name FROM dk_lab_lite_order_items i
         WHERE i.clinic_id = o.clinic_id AND i.order_id = o.id ORDER BY i.sort_order) AS test_names`;

interface LockedOrder {
  id: string;
  patient_id: string;
  encounter_id: string | null;
  fulfillment: OrderFulfillment;
  status: OrderStatus;
  result_version: number;
}

async function lockOrder(tx: Tx, clinicId: string, id: string): Promise<LockedOrder | undefined> {
  const [row] = await tx.execute<Row<LockedOrder>>(sql`
    SELECT id, patient_id, encounter_id, fulfillment, status, result_version
      FROM dk_lab_lite_orders
     WHERE clinic_id = ${clinicId}::uuid AND id = ${id}::uuid FOR UPDATE`);
  return row;
}

/** No decision means no, and so does an agreement to an older notice (patient migration 0027). */
async function whatsappConsent(
  tx: Tx,
  clinicId: string,
  patientId: string,
): Promise<{ granted: boolean; language: 'en' | 'hi' }> {
  const [row] = await tx.execute<{ granted: boolean; language: 'en' | 'hi' }>(sql`
    SELECT agreed AS granted, language
      FROM app.latest_consent(${clinicId}::uuid, ${patientId}::uuid, 'whatsapp_rx')`);
  return row ?? { granted: false, language: 'en' };
}

async function loadDetail(
  tx: Tx,
  clinicId: string,
  id: string,
  seeResults: boolean,
): Promise<LabOrderDetail | null> {
  const [order] = await tx.execute<Row<Omit<LabOrderDetail, 'items' | 'results'>>>(sql`
    SELECT ${SUMMARY_COLUMNS}, o.result_version, o.shared_version,
           o.collected_at::text AS collected_at, o.reviewed_at::text AS reviewed_at,
           o.shared_at::text AS shared_at, o.cancel_reason
      FROM dk_lab_lite_orders o
      JOIN patients p ON p.clinic_id = o.clinic_id AND p.id = o.patient_id
     WHERE o.clinic_id = ${clinicId}::uuid AND o.id = ${id}::uuid`);
  if (!order) return null;

  const items = await tx.execute<Row<LabOrderItem>>(sql`
    SELECT id, test_name, sample_type, unit, reference_range, price_paise
      FROM dk_lab_lite_order_items
     WHERE clinic_id = ${clinicId}::uuid AND order_id = ${id}::uuid ORDER BY sort_order`);

  const results: LabResultVersion[] = [];
  if (seeResults) {
    const rows = await tx.execute<{
      id: string;
      version: number;
      order_item_id: string | null;
      value: string | null;
      abnormal: boolean;
      file_type: ReportFileType | null;
      file_size: number | null;
      entered_at: string;
    }>(sql`
      SELECT r.id, r.version, r.order_item_id, r.value, r.abnormal, r.file_type, r.file_size,
             r.entered_at::text AS entered_at
        FROM dk_lab_lite_results r
       WHERE r.clinic_id = ${clinicId}::uuid AND r.order_id = ${id}::uuid
         AND r.version <= ${order.result_version}
       ORDER BY r.version DESC`);
    for (const r of rows) {
      let v = results.at(-1);
      if (v?.version !== r.version) {
        v = { version: r.version, entered_at: r.entered_at, values: [], file: null };
        results.push(v);
      }
      if (r.order_item_id !== null && r.value !== null) {
        v.values.push({ item_id: r.order_item_id, value: r.value, abnormal: r.abnormal });
      } else if (r.file_type !== null && r.file_size !== null) {
        v.file = { id: r.id, type: r.file_type, size: r.file_size };
      }
    }
  }
  const message = (await latestDeliveries(tx, 'lab_ready', [id])).get(id);
  return {
    ...order,
    whatsapp_consent: (await whatsappConsent(tx, clinicId, order.patient_id)).granted,
    delivery: message ? { state: message.state, reason: message.reason } : null,
    items: [...items],
    results,
  };
}

export interface LabLiteApiOptions {
  /** Fixed values over the clinic's own (tests). */
  settings?: Partial<LabLiteSettings>;
}

export function createLabLiteApi(options: LabLiteApiOptions = {}) {
  const configOf = async (tx: Tx, clinicId: string): Promise<LabLiteSettings> => ({
    ...(await clinicSettings(tx, clinicId, manifest.id, settings)),
    ...options.settings,
  });

  const build: DockApi['build'] = (r) => {
    r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

    // ───────────── Test list ─────────────

    r.get('/tests', requireRole(...ALL), async (c) => {
      const { clinicId } = clinicOf(c);
      const { tests, cfg } = await clinicTx(c, async (tx) => ({
        cfg: await configOf(tx, clinicId),
        tests: await tx.execute<Row<LabTest>>(sql`
          SELECT id, name, sample_type, unit, reference_range, price_paise
            FROM dk_lab_lite_tests
           WHERE clinic_id = ${clinicId}::uuid AND active
           ORDER BY lower(name) LIMIT 500`),
      }));
      return c.json({ ok: true, tests, settings: cfg, can: permissionsFor(c.get('role')) });
    });

    r.post('/tests', requireRole(...ORDER_ROLES), (c) => saveTest(c, null));
    r.put('/tests/:id', requireRole(...ORDER_ROLES), (c) => {
      const id = UuidParamSchema.safeParse(c.req.param('id'));
      return id.success ? saveTest(c, id.data) : c.json({ error: 'invalid_id' }, 400);
    });

    async function saveTest(c: Context<DockEnv>, id: string | null) {
      const body = SaveTestInputSchema.safeParse(await jsonBody(c));
      if (!body.success) return c.json({ error: 'invalid_body' }, 400);
      const { clinicId } = clinicOf(c);
      const t = body.data;
      try {
        const saved = await clinicTx(c, async (tx) => {
          const [row] = await tx.execute<{ id: string }>(
            id === null
              ? sql`
                INSERT INTO dk_lab_lite_tests
                  (clinic_id, name, sample_type, unit, reference_range, price_paise)
                VALUES (${clinicId}::uuid, ${t.name}, ${t.sample_type}, ${t.unit},
                        ${t.reference_range}, ${t.price_paise})
                RETURNING id`
              : sql`
                UPDATE dk_lab_lite_tests
                   SET name = ${t.name}, sample_type = ${t.sample_type}, unit = ${t.unit},
                       reference_range = ${t.reference_range}, price_paise = ${t.price_paise}
                 WHERE clinic_id = ${clinicId}::uuid AND id = ${id}::uuid AND active
                RETURNING id`,
          );
          if (row) await audit(tx, c, 'lab.test_saved', 'lab_test', row.id, { new: id === null });
          return row;
        });
        if (!saved) return c.json({ error: 'test_not_found' }, 404);
        return c.json({ ok: true, id: saved.id }, id === null ? 201 : 200);
      } catch (err) {
        if (hasCode(err, '23505')) return c.json({ error: 'test_name_exists' }, 409);
        throw err;
      }
    }

    // Removed from the list, kept for the orders that used it.
    r.delete('/tests/:id', requireRole(...ORDER_ROLES), async (c) => {
      const id = UuidParamSchema.safeParse(c.req.param('id'));
      if (!id.success) return c.json({ error: 'invalid_id' }, 400);
      const { clinicId } = clinicOf(c);
      const row = await clinicTx(c, async (tx) => {
        const [t] = await tx.execute<{ id: string }>(sql`
          UPDATE dk_lab_lite_tests SET active = false
           WHERE clinic_id = ${clinicId}::uuid AND id = ${id.data}::uuid AND active RETURNING id`);
        if (t) await audit(tx, c, 'lab.test_removed', 'lab_test', t.id);
        return t;
      });
      return row ? c.json({ ok: true }) : c.json({ error: 'test_not_found' }, 404);
    });

    // ───────────── Orders ─────────────

    // Orders that still need work first, so a long history can't push them off the list.
    r.get('/orders', requireRole(...ALL), async (c) => {
      const { clinicId } = clinicOf(c);
      const orders = await clinicTx(c, (tx) =>
        tx.execute<Row<LabOrderSummary>>(sql`
          SELECT ${SUMMARY_COLUMNS}
            FROM dk_lab_lite_orders o
            JOIN patients p ON p.clinic_id = o.clinic_id AND p.id = o.patient_id
           WHERE o.clinic_id = ${clinicId}::uuid
           ORDER BY o.status IN ('ordered', 'collected', 'resulted') DESC, o.ordered_at DESC
           LIMIT 300`),
      );
      return c.json({ ok: true, orders, can: permissionsFor(c.get('role')) });
    });

    r.get('/orders/:id', requireRole(...ALL), async (c) => {
      const id = UuidParamSchema.safeParse(c.req.param('id'));
      if (!id.success) return c.json({ error: 'invalid_id' }, 400);
      const { clinicId } = clinicOf(c);
      const can = permissionsFor(c.get('role'));
      const order = await clinicTx(c, (tx) => loadDetail(tx, clinicId, id.data, can.see_results));
      return order ? c.json({ ok: true, order, can }) : c.json({ error: 'order_not_found' }, 404);
    });

    r.get('/patients/:id/orders', requireRole(...ALL), async (c) => {
      const id = UuidParamSchema.safeParse(c.req.param('id'));
      if (!id.success) return c.json({ error: 'invalid_id' }, 400);
      const { clinicId } = clinicOf(c);
      const orders = await clinicTx(c, (tx) =>
        tx.execute<Row<LabOrderSummary>>(sql`
          SELECT ${SUMMARY_COLUMNS}
            FROM dk_lab_lite_orders o
            JOIN patients p ON p.clinic_id = o.clinic_id AND p.id = o.patient_id
           WHERE o.clinic_id = ${clinicId}::uuid AND o.patient_id = ${id.data}::uuid
           ORDER BY o.ordered_at DESC LIMIT 100`),
      );
      return c.json({ ok: true, orders, can: permissionsFor(c.get('role')) });
    });

    // The consult page passes only the visit id, so the visit's orders are read through it.
    r.get('/encounters/:id/orders', requireRole(...ALL), async (c) => {
      const id = UuidParamSchema.safeParse(c.req.param('id'));
      if (!id.success) return c.json({ error: 'invalid_id' }, 400);
      const { clinicId } = clinicOf(c);
      const orders = await clinicTx(c, (tx) =>
        tx.execute<Row<LabOrderSummary>>(sql`
          SELECT ${SUMMARY_COLUMNS}
            FROM dk_lab_lite_orders o
            JOIN patients p ON p.clinic_id = o.clinic_id AND p.id = o.patient_id
           WHERE o.clinic_id = ${clinicId}::uuid AND o.encounter_id = ${id.data}::uuid
             AND o.status <> 'cancelled'
           ORDER BY o.ordered_at DESC LIMIT 20`),
      );
      return c.json({ ok: true, orders });
    });

    r.get('/visits', requireRole(...ORDER_ROLES), async (c) => {
      const { clinicId } = clinicOf(c);
      const visits = await clinicTx(c, (tx) =>
        tx.execute<Row<LabVisit>>(sql`
          SELECT e.id AS encounter_id, e.token_number, p.full_name AS patient_name
            FROM encounters e
            JOIN patients p ON p.clinic_id = e.clinic_id AND p.id = e.patient_id
           WHERE e.clinic_id = ${clinicId}::uuid AND e.status <> 'cancelled'
             AND (e.created_at AT TIME ZONE 'Asia/Kolkata')::date
                 = (now() AT TIME ZONE 'Asia/Kolkata')::date
           ORDER BY e.token_number LIMIT 300`),
      );
      return c.json({ ok: true, visits });
    });

    r.post(
      '/orders',
      requireRole(...ORDER_ROLES),
      checkMeter(manifest, 'orders_created'),
      async (c) => {
        const body = CreateOrderInputSchema.safeParse(await jsonBody(c));
        if (!body.success) return c.json({ error: 'invalid_body' }, 400);
        const input = body.data;
        const ctx = clinicOf(c);

        const out = await clinicTx(c, async (tx) => {
          const [visit] = await tx.execute<{ patient_id: string; status: string }>(sql`
            SELECT patient_id, status FROM encounters
             WHERE clinic_id = ${ctx.clinicId}::uuid AND id = ${input.encounter_id}::uuid`);
          if (!visit) return { error: 'encounter_not_found' as const, status: 404 as const };
          if (input.patient_id && input.patient_id !== visit.patient_id) {
            return { error: 'patient_mismatch' as const, status: 409 as const };
          }
          if (visit.status === 'cancelled') {
            return { error: 'encounter_cancelled' as const, status: 409 as const };
          }

          const cfg = await configOf(tx, ctx.clinicId);
          if (cfg.own_test_list_only && input.other_tests.length > 0) {
            return { error: 'test_not_on_list' as const, status: 400 as const };
          }
          const listed: LabTest[] = [];
          for (const testId of input.test_ids) {
            const [t] = await tx.execute<Row<LabTest>>(sql`
              SELECT id, name, sample_type, unit, reference_range, price_paise
                FROM dk_lab_lite_tests
               WHERE clinic_id = ${ctx.clinicId}::uuid AND id = ${testId}::uuid AND active`);
            if (!t) return { error: 'test_not_found' as const, status: 404 as const };
            listed.push(t);
          }
          const items = [
            ...listed,
            ...input.other_tests.map((name) => ({
              id: null,
              name,
              sample_type: cfg.sample_types[0] ?? 'Other',
              unit: null,
              reference_range: null,
              price_paise: 0,
            })),
          ];

          // One order at a time per clinic, so two can't take the same number.
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtextextended(${`lab-lite:${ctx.clinicId}`}, 0))`,
          );
          const fulfillment: OrderFulfillment = input.fulfillment ?? 'in_clinic';
          const [order] = await tx.execute<{ id: string }>(sql`
            INSERT INTO dk_lab_lite_orders
              (clinic_id, patient_id, encounter_id, order_number, ordered_by, fulfillment)
            VALUES (${ctx.clinicId}::uuid, ${visit.patient_id}::uuid, ${input.encounter_id}::uuid,
                    (SELECT coalesce(max(order_number), 0) + 1 FROM dk_lab_lite_orders
                      WHERE clinic_id = ${ctx.clinicId}::uuid),
                    ${ctx.userId}::uuid, ${fulfillment})
            RETURNING id`);
          if (!order) throw new Error('lab_order_insert_failed');
          for (const [i, t] of items.entries()) {
            await tx.execute(sql`
              INSERT INTO dk_lab_lite_order_items
                (clinic_id, order_id, test_id, test_name, sample_type, unit, reference_range,
                 price_paise, sort_order)
              VALUES (${ctx.clinicId}::uuid, ${order.id}::uuid, ${t.id}::uuid, ${t.name},
                      ${t.sample_type}, ${t.unit}, ${t.reference_range}, ${t.price_paise}, ${i})`);
          }
          await audit(tx, c, 'lab.ordered', 'lab_order', order.id, {
            tests: items.length,
            fulfillment,
          });
          await announce(
            tx,
            c,
            'lab.ordered',
            { id: order.id, patient_id: visit.patient_id, encounter_id: input.encounter_id },
            0,
          );
          return { error: null, order: await loadDetail(tx, ctx.clinicId, order.id, true) };
        });
        if (out.error !== null) return c.json({ error: out.error }, out.status);
        return c.json({ ok: true, order: out.order }, 201);
      },
    );

    /** One step on one order: lock it, check where it is, change it, audit, return the new state. */
    async function step(
      c: Context<DockEnv>,
      from: readonly OrderStatus[],
      change: (tx: Tx, order: LockedOrder) => Promise<{ error: string } | undefined>,
    ) {
      const id = UuidParamSchema.safeParse(c.req.param('id'));
      if (!id.success) return c.json({ error: 'invalid_id' }, 400);
      const { clinicId } = clinicOf(c);
      const seeResults = permissionsFor(c.get('role')).see_results;
      const out = await clinicTx(c, async (tx) => {
        const order = await lockOrder(tx, clinicId, id.data);
        if (!order) return { error: 'order_not_found', status: 404 as const };
        if (!from.includes(order.status)) {
          return { error: 'wrong_status', status: 409 as const };
        }
        const refused = await change(tx, order);
        if (refused) return { error: refused.error, status: 409 as const };
        return { error: null, order: await loadDetail(tx, clinicId, order.id, seeResults) };
      });
      if (out.error !== null) return c.json({ error: out.error }, out.status);
      return c.json({ ok: true, order: out.order });
    }

    r.post('/orders/:id/collect', requireRole(...RECORD_ROLES), (c) =>
      step(c, ['ordered'], async (tx, order) => {
        if (order.fulfillment === 'outside') return { error: 'outside_order_no_collect' };
        const ctx = clinicOf(c);
        await tx.execute(sql`
          UPDATE dk_lab_lite_orders
             SET status = 'collected', collected_by = ${ctx.userId}::uuid, collected_at = now()
           WHERE clinic_id = ${ctx.clinicId}::uuid AND id = ${order.id}::uuid`);
        await audit(tx, c, 'lab.collected', 'lab_order', order.id);
      }),
    );

    r.post('/orders/:id/review', requireRole(...ORDER_ROLES), (c) =>
      step(c, ['ordered'], async (tx, order) => {
        if (order.fulfillment !== 'outside') return { error: 'only_outside_order_reviewable' };
        const ctx = clinicOf(c);
        await tx.execute(sql`
          UPDATE dk_lab_lite_orders
             SET status = 'reviewed', reviewed_by = ${ctx.userId}::uuid, reviewed_at = now()
           WHERE clinic_id = ${ctx.clinicId}::uuid AND id = ${order.id}::uuid`);
        await audit(tx, c, 'lab.outside_reviewed', 'lab_order', order.id);
      }),
    );

    r.post('/orders/:id/cancel', requireRole(...RECORD_ROLES), async (c) => {
      const body = CancelOrderInputSchema.safeParse(await jsonBody(c));
      if (!body.success) return c.json({ error: 'reason_required' }, 400);
      return step(c, ['ordered', 'collected'], async (tx, order) => {
        const ctx = clinicOf(c);
        await tx.execute(sql`
          UPDATE dk_lab_lite_orders
             SET status = 'cancelled', cancel_reason = ${body.data.reason},
                 cancelled_by = ${ctx.userId}::uuid, cancelled_at = now()
           WHERE clinic_id = ${ctx.clinicId}::uuid AND id = ${order.id}::uuid`);
        // The typed reason stays on the order: it could mention the patient.
        await audit(tx, c, 'lab.cancelled', 'lab_order', order.id, { was: order.status });
      });
    });

    // ───────────── Results ─────────────

    r.post('/orders/:id/results', requireRole(...RECORD_ROLES), async (c) => {
      const id = UuidParamSchema.safeParse(c.req.param('id'));
      if (!id.success) return c.json({ error: 'invalid_id' }, 400);
      const tooLarge = () => c.json({ error: 'file_too_large' }, 413);
      if (Number(c.req.header('content-length') ?? '0') > MAX_FILE_BYTES + FORM_OVERHEAD_BYTES) {
        return tooLarge();
      }

      const form = await c.req.formData().catch(() => null);
      const rawData = form?.get('data');
      let data: unknown = null;
      try {
        data = typeof rawData === 'string' ? JSON.parse(rawData) : null;
      } catch {
        // Falls through to invalid_body. The parse error would quote the values (L-039).
      }
      const body = SaveResultsInputSchema.safeParse(data);
      if (!body.success) return c.json({ error: 'invalid_body' }, 400);
      const input = body.data;

      const upload = form?.get('file');
      let bytes: Uint8Array | null = null;
      let fileType: ReportFileType | null = null;
      if (upload && typeof upload !== 'string') {
        if (upload.size > MAX_FILE_BYTES) return tooLarge();
        bytes = new Uint8Array(await upload.arrayBuffer());
        fileType = sniffReportType(bytes);
        if (!fileType) return c.json({ error: 'file_type_not_allowed' }, 415);
      }

      const ctx = clinicOf(c);
      const storage = c.get('storage');
      let fileKey: string | null = null;
      if (bytes && fileType) {
        if (!storage) return c.json({ error: 'storage_unavailable' }, 503);
        // Don't store a file for an order that can't take it. The step below checks again.
        const current = await clinicTx(c, async (tx) => {
          const [o] = await tx.execute<{ status: OrderStatus; fulfillment: OrderFulfillment }>(sql`
            SELECT status, fulfillment FROM dk_lab_lite_orders
             WHERE clinic_id = ${ctx.clinicId}::uuid AND id = ${id.data}::uuid`);
          return o;
        });
        if (!current) return c.json({ error: 'order_not_found' }, 404);
        if (
          current.status === 'cancelled' ||
          (current.fulfillment === 'in_clinic' &&
            (current.status === 'ordered' || current.status === 'reviewed'))
        ) {
          return c.json({ error: 'wrong_status' }, 409);
        }
        fileKey = `clinics/${ctx.clinicId}/lab/${crypto.randomUUID()}.${FILE_EXTENSION[fileType]}`;
        try {
          await storage.put(fileKey, bytes, { contentType: fileType });
        } catch (err) {
          if (hasCode(err, 'clinic_quota_exceeded')) {
            return c.json({ error: 'storage_full' }, 507);
          }
          if (hasCode(err, 'object_too_large')) return tooLarge();
          return c.json({ error: 'storage_unavailable' }, 503);
        }
      }

      const res = await step(
        c,
        ['ordered', 'collected', 'reviewed', 'resulted', 'shared'],
        async (tx, order) => {
          if (
            order.fulfillment === 'in_clinic' &&
            (order.status === 'ordered' || order.status === 'reviewed')
          ) {
            return { error: 'wrong_status' };
          }
          if (order.result_version !== input.base_version) return { error: 'changed_meanwhile' };
          const items = await tx.execute<{ id: string }>(sql`
            SELECT id FROM dk_lab_lite_order_items
             WHERE clinic_id = ${ctx.clinicId}::uuid AND order_id = ${order.id}::uuid`);
          const known = new Set(items.map((i) => i.id));
          if (input.values.some((v) => !known.has(v.item_id))) return { error: 'item_not_found' };

          const version = order.result_version + 1;
          let file: { key: string; type: string; size: number } | null =
            fileKey && fileType && bytes
              ? { key: fileKey, type: fileType, size: bytes.byteLength }
              : null;
          if (!file && input.keep_file && order.result_version > 0) {
            const [prev] = await tx.execute<{ key: string; type: string; size: number }>(sql`
              SELECT file_key AS key, file_type AS type, file_size AS size
                FROM dk_lab_lite_results
               WHERE clinic_id = ${ctx.clinicId}::uuid AND order_id = ${order.id}::uuid
                 AND version = ${order.result_version} AND order_item_id IS NULL`);
            file = prev ?? null;
          }
          if (!file && input.values.length < known.size) return { error: 'result_incomplete' };

          for (const v of input.values) {
            await tx.execute(sql`
              INSERT INTO dk_lab_lite_results
                (clinic_id, order_id, order_item_id, version, value, abnormal, entered_by)
              VALUES (${ctx.clinicId}::uuid, ${order.id}::uuid, ${v.item_id}::uuid, ${version},
                      ${v.value}, ${v.abnormal}, ${ctx.userId}::uuid)`);
          }
          if (file) {
            await tx.execute(sql`
              INSERT INTO dk_lab_lite_results
                (clinic_id, order_id, version, file_key, file_type, file_size, entered_by)
              VALUES (${ctx.clinicId}::uuid, ${order.id}::uuid, ${version}, ${file.key},
                      ${file.type}, ${file.size}, ${ctx.userId}::uuid)`);
          }
          await tx.execute(sql`
            UPDATE dk_lab_lite_orders
               SET status = CASE WHEN status IN ('ordered', 'collected', 'reviewed') THEN 'resulted' ELSE status END,
                   result_version = ${version},
                   resulted_by = ${ctx.userId}::uuid, resulted_at = now()
             WHERE clinic_id = ${ctx.clinicId}::uuid AND id = ${order.id}::uuid`);
          await audit(
            tx,
            c,
            version === 1 ? 'lab.resulted' : 'lab.corrected',
            'lab_order',
            order.id,
            { version, values: input.values.length, file: file !== null },
          );
          await announce(tx, c, 'lab.resulted', order, version);
        },
      );
      // Refused, so nothing points at the new file. A thrown error leaves it: the save may have
      // reached the database, and a stray file is better than a lost report.
      if (res.status !== 200 && fileKey) await storage?.delete(fileKey).catch(() => undefined);
      return res;
    });

    r.get('/orders/:id/files/:fileId', requireRole(...RECORD_ROLES), async (c) => {
      const id = UuidParamSchema.safeParse(c.req.param('id'));
      const fileId = UuidParamSchema.safeParse(c.req.param('fileId'));
      if (!id.success || !fileId.success) return c.json({ error: 'invalid_id' }, 400);
      const storage = c.get('storage');
      if (!storage) return c.json({ error: 'storage_unavailable' }, 503);
      const { clinicId } = clinicOf(c);
      const file = await clinicTx(c, async (tx) => {
        const [row] = await tx.execute<{ key: string; type: ReportFileType; version: number }>(sql`
          SELECT r.file_key AS key, r.file_type AS type, r.version
            FROM dk_lab_lite_results r
            JOIN dk_lab_lite_orders o ON o.clinic_id = r.clinic_id AND o.id = r.order_id
           WHERE r.clinic_id = ${clinicId}::uuid AND r.order_id = ${id.data}::uuid
             AND r.id = ${fileId.data}::uuid AND r.file_key IS NOT NULL
             AND r.version <= o.result_version`);
        if (row) {
          await audit(tx, c, 'lab.report_opened', 'lab_order', id.data, { version: row.version });
        }
        return row;
      });
      const object = file ? await storage.get(file.key) : null;
      if (!file || !object) return c.json({ error: 'file_not_found' }, 404);
      return new Response(new Uint8Array(object.body), {
        headers: {
          'Content-Type': file.type,
          'Content-Disposition': `attachment; filename="lab-report.${FILE_EXTENSION[file.type]}"`,
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-store',
        },
      });
    });

    // ───────────── Tell the patient ─────────────

    r.post('/orders/:id/share', requireRole(...ALL), async (c) => {
      const input = ShareInputSchema.safeParse((await jsonBody(c)) ?? {});
      if (!input.success) return c.json({ error: 'invalid_body' }, 400);
      let url: string | null = null;
      const res = await step(c, ['resulted', 'shared'], async (tx, order) => {
        const ctx = clinicOf(c);
        const consent = await whatsappConsent(tx, ctx.clinicId, order.patient_id);
        if (!consent.granted) return { error: 'whatsapp_consent_required' };
        let sending = false;
        if (!input.data.by_hand) {
          const { outcome } = await addMessage(tx, {
            kind: 'lab_ready',
            entityId: order.id,
            patientId: order.patient_id,
            language: consent.language,
            key: `lab_ready:${order.id}:v${order.result_version}`,
          });
          if (outcome === 'opted_out') return { error: 'whatsapp_opted_out' };
          // Anything else (off, limit reached, already told about this result): by hand.
          sending = outcome === 'ok';
        }
        const [patient] = await tx.execute<{ phone: string }>(sql`
          SELECT phone FROM patients
           WHERE clinic_id = ${ctx.clinicId}::uuid AND id = ${order.patient_id}::uuid`);
        if (!patient) return { error: 'patient_not_found' };
        if (!sending) url = buildShareUrl(patient.phone);
        await tx.execute(sql`
          UPDATE dk_lab_lite_orders
             SET status = 'shared', shared_version = result_version,
                 shared_by = ${ctx.userId}::uuid, shared_at = now()
           WHERE clinic_id = ${ctx.clinicId}::uuid AND id = ${order.id}::uuid`);
        await audit(tx, c, 'lab.shared', 'lab_order', order.id, { version: order.result_version });
        await announce(tx, c, 'lab.shared', order, order.result_version);
      });
      if (res.status !== 200) return res;
      const { order } = (await res.json()) as { order: LabOrderDetail };
      return c.json({ ok: true, order, wa_me_url: url });
    });
  };
  return defineDockApi(manifest, build, {
    readableWhenOff: ['/patients/:id/orders', '/orders/:id', '/orders/:id/files/:fileId'],
  });
}

export const api = createLabLiteApi();

// Port 1: events this dock consumes (each must be listed in manifest.events.consumes).
export const subscriptions: DockSubscriptions = {};
