import {
  asRole,
  attempt,
  buildWorld,
  openStack,
  refreshMirror,
  type World,
} from '@clinic-os/db/testing';
import {
  createDbEntitlements,
  createDockRouter,
  type DockEnv,
  type DockObjectStorage,
} from '@clinic-os/dock-sdk/server';
import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLabLiteApi } from '../api';
import { SHARE_MESSAGE, type LabOrderDetail } from '../api/schemas';

const s = openStack();
const owner = s.patient;
let w: World;

const files = new Map<string, { body: Uint8Array; contentType: string }>();
const storage: DockObjectStorage = {
  kind: 'test',
  put: (key, body, options) => {
    const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
    const contentType = options?.contentType ?? '';
    files.set(key, { body: bytes, contentType });
    return Promise.resolve({ key, size: bytes.byteLength, contentType });
  },
  get: (key) => {
    const f = files.get(key);
    return Promise.resolve(f ? { key, size: f.body.byteLength, ...f } : null);
  },
  head: () => Promise.resolve(null),
  delete: (key) => {
    files.delete(key);
    return Promise.resolve();
  },
  list: () => Promise.resolve([...files.keys()]),
};

beforeAll(async () => {
  w = await buildWorld(s);
  for (const c of [w.a, w.b]) {
    await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                    VALUES (${c.clinicId}, 'lab-lite', true, 'override')`;
    await refreshMirror(s, c.clinicId);
  }
});
afterAll(async () => {
  await s.end();
});

type Role = 'owner' | 'doctor' | 'nurse' | 'receptionist' | 'lab';
interface Reply {
  status: number;
  error?: string;
  order: LabOrderDetail;
  [key: string]: unknown;
}

function appFor(role: Role, clinic = w.a, api = createLabLiteApi()) {
  const app = new Hono<DockEnv>();
  app.use('*', async (c, next) => {
    c.set('clinic', { clinicId: clinic.clinicId, userId: clinic.ownerId });
    c.set('role', role);
    c.set('db', s.orm('patientApp'));
    c.set('storage', storage);
    await next();
  });
  app.route('/lab', createDockRouter(api, createDbEntitlements(s.orm('controlApp'))));
  return app;
}
async function call(role: Role, method: string, path: string, body?: unknown): Promise<Reply> {
  const isForm = body instanceof FormData;
  const res = await appFor(role).request(`/lab${path}`, {
    method,
    ...(body === undefined
      ? {}
      : isForm
        ? { body }
        : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  });
  return { ...((await res.json()) as Reply), status: res.status };
}
function results(data: object, file?: Uint8Array<ArrayBuffer>): FormData {
  const form = new FormData();
  form.set('data', JSON.stringify(data));
  if (file) form.set('file', new File([file], 'anything.bin'));
  return form;
}
const PDF = new Uint8Array(new TextEncoder().encode('%PDF-1.7 made-up report'));
const newOrder = async (names = ['Sample test A']) =>
  (
    await call('doctor', 'POST', '/orders', {
      encounter_id: w.a.encounterId,
      other_tests: names,
    })
  ).order;
const collected = async (names?: string[]) => {
  const { id } = await newOrder(names);
  return (await call('nurse', 'POST', `/orders/${id}/collect`)).order;
};
const valueFor = (o: LabOrderDetail, value: string, base_version = 0, abnormal = false) =>
  results({ base_version, values: o.items.map((i) => ({ item_id: i.id, value, abnormal })) });
const consent = (granted: boolean, version = CONSENT_NOTICE_VERSION) => owner`
  INSERT INTO consents (clinic_id, patient_id, purpose, granted, notice_version, language, recorded_by, recorded_at)
  VALUES (${w.a.clinicId}, ${w.a.patientId}, 'whatsapp_rx', ${granted}, ${version}, 'en',
          ${w.a.ownerId}, clock_timestamp())`;

describe('lab order from start to finish', () => {
  it('orders from the list, collects, records, corrects and shares', async () => {
    const test = await call('owner', 'POST', '/tests', {
      name: 'Sample test L',
      sample_type: 'Urine',
      unit: 'units',
      reference_range: 'Example range',
      price_paise: 12_345,
    });
    expect(test.status).toBe(201);
    expect(
      (await call('owner', 'POST', '/tests', { name: ' sample TEST l', sample_type: 'Urine' }))
        .error,
    ).toBe('test_name_exists');

    const visits = await call('doctor', 'GET', '/visits');
    expect(visits.visits).toEqual([
      { encounter_id: w.a.encounterId, token_number: 1, patient_name: 'Test Patient A' },
    ]);
    const placed = await call('doctor', 'POST', '/orders', {
      encounter_id: w.a.encounterId,
      patient_id: w.a.patientId,
      test_ids: [test.id],
      other_tests: ['Typed test'],
    });
    expect(placed.status).toBe(201);
    const o = placed.order;
    expect(o).toMatchObject({ status: 'ordered', order_number: 1, patient_id: w.a.patientId });
    expect(o.items.map((i) => [i.test_name, i.sample_type, i.price_paise])).toEqual([
      ['Sample test L', 'Urine', 12_345],
      ['Typed test', 'Blood', 0],
    ]);

    // A later change to the list doesn't rewrite the order.
    await call('owner', 'PUT', `/tests/${String(test.id)}`, {
      name: 'Renamed',
      sample_type: 'Blood',
    });

    expect((await call('nurse', 'POST', `/orders/${o.id}/results`, valueFor(o, '1'))).error).toBe(
      'wrong_status',
    );
    expect((await call('nurse', 'POST', `/orders/${o.id}/collect`)).order.status).toBe('collected');
    const [first] = o.items;
    const partial = results({ base_version: 0, values: [{ item_id: first?.id, value: '1' }] });
    expect((await call('nurse', 'POST', `/orders/${o.id}/results`, partial)).error).toBe(
      'result_incomplete',
    );
    const done = await call('nurse', 'POST', `/orders/${o.id}/results`, valueFor(o, '900', 0));
    expect(done.order).toMatchObject({ status: 'resulted', result_version: 1 });
    expect(done.order.items[0]?.test_name).toBe('Sample test L');
    // Stored as typed, not graded.
    expect(done.order.results[0]?.values.every((v) => v.value === '900' && !v.abnormal)).toBe(true);

    const fixed = await call('nurse', 'POST', `/orders/${o.id}/results`, valueFor(o, '9', 1, true));
    expect(fixed.order.results.map((r) => [r.version, r.values[0]?.value])).toEqual([
      [2, '9'],
      [1, '900'],
    ]);
    expect(
      (await call('nurse', 'POST', `/orders/${o.id}/results`, valueFor(o, '8', 1))).error,
    ).toBe('changed_meanwhile');

    // No decision, then a yes that was withdrawn: both are a no.
    expect((await call('receptionist', 'POST', `/orders/${o.id}/share`)).error).toBe(
      'whatsapp_consent_required',
    );
    await consent(true);
    await consent(false);
    expect((await call('receptionist', 'POST', `/orders/${o.id}/share`)).status).toBe(409);
    // So is a yes to an older notice (T-138).
    await consent(true, '2026-12-v1');
    expect((await call('receptionist', 'POST', `/orders/${o.id}/share`)).error).toBe(
      'whatsapp_consent_required',
    );
    expect((await call('receptionist', 'GET', `/orders/${o.id}`)).order.whatsapp_consent).toBe(
      false,
    );
    await consent(true);
    const shared = await call('receptionist', 'POST', `/orders/${o.id}/share`);
    expect(shared.order).toMatchObject({ status: 'shared', shared_version: 2, results: [] });
    const url = new URL(String(shared.wa_me_url));
    expect(url.hostname).toBe('wa.me');
    expect([...url.searchParams]).toEqual([['text', SHARE_MESSAGE]]);

    const late = await call('doctor', 'POST', `/orders/${o.id}/results`, valueFor(o, '7', 2));
    expect(late.order).toMatchObject({ status: 'shared', result_version: 3, shared_version: 2 });

    const mine = await call('nurse', 'GET', `/patients/${w.a.patientId}/orders`);
    expect((mine.orders as { id: string }[]).map((x) => x.id)).toContain(o.id);
    const visit = await call('doctor', 'GET', `/encounters/${w.a.encounterId}/orders`);
    expect((visit.orders as { id: string }[]).map((x) => x.id)).toContain(o.id);

    const logs = await owner<{ action: string; metadata: unknown }[]>`
      SELECT action, metadata FROM audit_logs
       WHERE clinic_id = ${w.a.clinicId} AND entity_id = ${o.id} ORDER BY occurred_at`;
    expect(logs.map((l) => l.action)).toEqual([
      'lab.ordered',
      'lab.collected',
      'lab.resulted',
      'lab.corrected',
      'lab.shared',
      'lab.corrected',
    ]);
    const events = await owner<{ type: string; payload: unknown }[]>`
      SELECT type, payload FROM event_outbox
       WHERE clinic_id = ${w.a.clinicId} AND payload->>'order_id' = ${o.id} ORDER BY occurred_at`;
    expect(events.map((e) => e.type)).toEqual([
      'lab.ordered',
      'lab.resulted',
      'lab.resulted',
      'lab.shared',
      'lab.resulted',
    ]);
    for (const e of events) {
      expect(e.payload).toEqual({
        order_id: o.id,
        patient_id: w.a.patientId,
        encounter_id: w.a.encounterId,
      });
    }
    expect(JSON.stringify(logs)).not.toMatch(/Test Patient|Sample test|Typed test|900|\+91/);
  });

  it('hands the message to the automatic sender when the clinic has it on (T-053)', async () => {
    const o = await collected();
    await call('nurse', 'POST', `/orders/${o.id}/results`, valueFor(o, '5'));
    await consent(true);
    const setSwitch = (on: boolean) => owner`
      INSERT INTO whatsapp_clinics (clinic_id, clinic_name, enabled, monthly_limit)
      VALUES (${w.a.clinicId}, 'Test Clinic', ${on}, 1000)
      ON CONFLICT (clinic_id) DO UPDATE SET enabled = ${on}`;
    await setSwitch(true);
    const told = await call('receptionist', 'POST', `/orders/${o.id}/share`);
    expect(told.wa_me_url).toBeNull();
    expect(told.order).toMatchObject({
      status: 'shared',
      delivery: { state: 'waiting', reason: null },
    });
    // Told about this result already, or staff want to do it themselves: the link.
    const again = await call('receptionist', 'POST', `/orders/${o.id}/share`);
    expect(String(again.wa_me_url)).toContain('https://wa.me/');
    const hand = await call('receptionist', 'POST', `/orders/${o.id}/share`, { by_hand: true });
    expect(String(hand.wa_me_url)).toContain('https://wa.me/');
    const queued =
      await owner`SELECT kind, details FROM whatsapp_messages WHERE entity_id = ${o.id}`;
    expect([...queued]).toEqual([{ kind: 'lab_ready', details: {} }]);
    await owner`DELETE FROM whatsapp_messages WHERE entity_id = ${o.id}`;
    await setSwitch(false);
  });

  it('refuses another patient, another clinic’s visit and an unlisted test when so set', async () => {
    const body = { encounter_id: w.a.encounterId, other_tests: ['X'] };
    expect(
      (await call('doctor', 'POST', '/orders', { ...body, patient_id: w.b.patientId })).error,
    ).toBe('patient_mismatch');
    expect(
      (await call('doctor', 'POST', '/orders', { ...body, encounter_id: w.b.encounterId })).status,
    ).toBe(404);
    const strict = appFor(
      'doctor',
      w.a,
      createLabLiteApi({ settings: { own_test_list_only: true } }),
    );
    const res = await strict.request('/lab/orders', { method: 'POST', body: JSON.stringify(body) });
    expect(await res.json()).toEqual({ error: 'test_not_on_list' });
  });

  it('shows receptionists the status but no values or files', async () => {
    const o = await collected();
    const saved = await call(
      'nurse',
      'POST',
      `/orders/${o.id}/results`,
      results({ base_version: 0, values: [] }, PDF),
    );
    expect(saved.order.results[0]?.file).toMatchObject({ type: 'application/pdf' });
    const seen = await call('receptionist', 'GET', `/orders/${o.id}`);
    expect(seen.order).toMatchObject({ status: 'resulted', results: [] });
    expect((await call('receptionist', 'GET', '/orders')).status).toBe(200);
  });

  it('stores a report, serves it safely to its own clinic only, and cleans up a refused one', async () => {
    const o = await collected();
    const path = `/orders/${o.id}/results`;
    const saved = await call('nurse', 'POST', path, results({ base_version: 0, values: [] }, PDF));
    const fileId = saved.order.results[0]?.file?.id ?? '';
    const res = await appFor('doctor').request(`/lab/orders/${o.id}/files/${fileId}`);
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await appFor('owner', w.b).request(`/lab/orders/${o.id}/files/${fileId}`)).status).toBe(
      404,
    );

    const resultedEvents = async () =>
      (
        await owner`SELECT 1 FROM event_outbox
                     WHERE type = 'lab.resulted' AND payload->>'order_id' = ${o.id}`
      ).length;
    const before = files.size;
    const stale = results({ base_version: 0, values: [] }, PDF);
    expect((await call('nurse', 'POST', path, stale)).error).toBe('changed_meanwhile');
    expect(files.size).toBe(before);
    expect(await resultedEvents()).toBe(1); // a refused save announces nothing

    // A correction can keep the report and add a value.
    const kept = results({
      base_version: 1,
      keep_file: true,
      values: [{ item_id: o.items[0]?.id, value: '2' }],
    });
    const next = await call('nurse', 'POST', path, kept);
    expect(next.order.results.map((r) => Boolean(r.file))).toEqual([true, true]);
  });

  it('cancels with a reason only before there is a result', async () => {
    const a = await newOrder();
    const cancelled = await call('nurse', 'POST', `/orders/${a.id}/cancel`, { reason: 'Mistake' });
    expect(cancelled.order).toMatchObject({ status: 'cancelled', cancel_reason: 'Mistake' });
    expect((await call('nurse', 'POST', `/orders/${a.id}/collect`)).error).toBe('wrong_status');
    const b = await collected();
    await call('nurse', 'POST', `/orders/${b.id}/results`, valueFor(b, '1'));
    expect((await call('nurse', 'POST', `/orders/${b.id}/cancel`, { reason: 'Late' })).status).toBe(
      409,
    );
  });

  it('gives orders placed at the same moment different numbers', async () => {
    const placed = await Promise.all([newOrder(), newOrder(), newOrder()]);
    expect(new Set(placed.map((o) => o.order_number)).size).toBe(3);
  });
});

describe('the database itself refuses wrong steps', () => {
  const sqlAsA = (text: string, params: unknown[]) =>
    asRole(s.patientApp, { userId: w.a.ownerId, clinicId: w.a.clinicId }, (q) =>
      attempt(q, text, params),
    );
  const move = (id: string, set: string) =>
    sqlAsA(`UPDATE dk_lab_lite_orders SET ${set} WHERE id = $1`, [id]);
  const by = () => `'${w.a.ownerId}'::uuid`;

  it('skipping, going back, and cancelling late or without a reason', async () => {
    const o = await newOrder();
    const FORWARD = 'lab_order_status_only_moves_forward';
    const skip = await move(
      o.id,
      `status = 'resulted', result_version = 1, collected_by = ${by()}, collected_at = now(),
       resulted_by = ${by()}, resulted_at = now()`,
    );
    expect(skip.message).toContain(FORWARD);
    expect((await move(o.id, `status = 'cancelled'`)).message).toContain(
      'dk_lab_lite_orders_cancelled',
    );
    await call('nurse', 'POST', `/orders/${o.id}/collect`);
    const back = await move(o.id, `status = 'ordered', collected_by = NULL, collected_at = NULL`);
    expect(back.code).toBe('23514');
    await call('nurse', 'POST', `/orders/${o.id}/results`, valueFor(o, '1'));
    const late = await move(
      o.id,
      `status = 'cancelled', cancel_reason = 'x', cancelled_by = ${by()}, cancelled_at = now()`,
    );
    expect(late.message).toContain(FORWARD);
    expect((await move(o.id, `patient_id = '${w.b.patientId}'`)).message).toContain('is_fixed');
  });

  it('a result before collection, a skipped version, a sealed version and an empty version', async () => {
    const o = await newOrder();
    const add = (version: number) =>
      sqlAsA(
        `INSERT INTO dk_lab_lite_results (clinic_id, order_id, order_item_id, version, value, entered_by)
         VALUES ($1, $2, $3, $4, '1', $5)`,
        [w.a.clinicId, o.id, o.items[0]?.id, version, w.a.ownerId],
      );
    expect((await add(1)).message).toContain('lab_sample_not_collected');
    await call('nurse', 'POST', `/orders/${o.id}/collect`);
    expect((await add(2)).message).toContain('lab_result_version_must_be_next');
    const empty = await move(
      o.id,
      `status = 'resulted', result_version = 1, resulted_by = ${by()}, resulted_at = now()`,
    );
    expect(empty.message).toContain('lab_result_incomplete');
    await call('nurse', 'POST', `/orders/${o.id}/results`, valueFor(o, '1'));
    expect((await add(1)).message).toContain('lab_result_version_must_be_next');
    const lateItem = await sqlAsA(
      `INSERT INTO dk_lab_lite_order_items (clinic_id, order_id, test_name, sample_type)
       VALUES ($1, $2, 'Late', 'Blood')`,
      [w.a.clinicId, o.id],
    );
    expect(lateItem.message).toContain('lab_order_is_fixed');
  });

  it('outside lab orders skip collection, allow doctor review, and accept attached reports', async () => {
    const created = await call('doctor', 'POST', '/orders', {
      encounter_id: w.a.encounterId,
      other_tests: ['Outside CBC'],
      fulfillment: 'outside',
    });
    expect(created.order).toMatchObject({ fulfillment: 'outside', status: 'ordered' });
    const oid = created.order.id;

    // Collection is refused for outside orders; in-clinic orders refuse /review.
    expect((await call('nurse', 'POST', `/orders/${oid}/collect`)).error).toBe(
      'outside_order_no_collect',
    );
    const clinicOrder = await newOrder();
    expect((await call('doctor', 'POST', `/orders/${clinicOrder.id}/review`)).error).toBe(
      'only_outside_order_reviewable',
    );

    // Only doctors/owners may mark an outside order done on paper.
    expect((await call('nurse', 'POST', `/orders/${oid}/review`)).status).toBe(403);
    expect((await call('receptionist', 'POST', `/orders/${oid}/review`)).status).toBe(403);
    expect((await call('lab', 'POST', `/orders/${oid}/review`)).status).toBe(403);
    const reviewed = await call('doctor', 'POST', `/orders/${oid}/review`);
    expect(reviewed.order).toMatchObject({ status: 'reviewed', fulfillment: 'outside' });
    expect(reviewed.order.reviewed_at).toBeTruthy();

    // Attaching a PDF report directly to a reviewed outside order moves it to resulted.
    const uploaded = await call(
      'doctor',
      'POST',
      `/orders/${oid}/results`,
      results({ base_version: 0, values: [] }, PDF),
    );
    expect(uploaded.order).toMatchObject({
      status: 'resulted',
      result_version: 1,
      fulfillment: 'outside',
    });
    expect(uploaded.order.results[0]?.file?.type).toBe('application/pdf');
    expect(uploaded.order.reviewed_at).toBeTruthy();

    // Also allow attaching a report straight on an ordered (unreviewed) outside order.
    const direct = await call('doctor', 'POST', '/orders', {
      encounter_id: w.a.encounterId,
      other_tests: ['Outside TSH'],
      fulfillment: 'outside',
    });
    const directRes = await call(
      'doctor',
      'POST',
      `/orders/${direct.order.id}/results`,
      valueFor(direct.order, '2.4'),
    );
    expect(directRes.order).toMatchObject({ status: 'resulted', result_version: 1 });
    expect(directRes.order.collected_at).toBeNull();
  });

  it('lab technician can run the full sample-to-report flow but cannot order or change tests', async () => {
    expect((await call('lab', 'POST', '/tests', { name: 'Nope' })).status).toBe(403);
    expect(
      (await call('lab', 'POST', '/orders', { encounter_id: w.a.encounterId, other_tests: ['X'] }))
        .status,
    ).toBe(403);

    const o = await newOrder();
    expect((await call('lab', 'GET', '/orders')).status).toBe(200);
    expect((await call('lab', 'POST', `/orders/${o.id}/collect`)).order.status).toBe('collected');

    const saved = await call(
      'lab',
      'POST',
      `/orders/${o.id}/results`,
      results({ base_version: 0, values: [{ item_id: o.items[0]?.id, value: '12.5' }] }, PDF),
    );
    expect(saved.order.status).toBe('resulted');
    const fileId = saved.order.results[0]?.file?.id;
    expect(fileId).toBeTruthy();
    expect((await appFor('lab').request(`/lab/orders/${o.id}/files/${fileId}`)).status).toBe(200);
    expect((await call('lab', 'POST', `/orders/${o.id}/share`, { by_hand: true })).status).toBe(
      200,
    );

    const toCancel = await newOrder();
    expect(
      (await call('lab', 'POST', `/orders/${toCancel.id}/cancel`, { reason: 'Patient left' })).order
        .status,
    ).toBe('cancelled');
  });
});
