// Whole medicine lists and pharmacist signatures (T-057), Super Admin only.
// The lists live in the shared patient database, which accepts changes only as signed commands.
// The history row is written first, in the same control transaction: if the medicine database
// refuses or can't be reached, the history row goes too, and the other way round.
import { withUser } from '@clinic-os/db/client';
import { importClinicDbKeys } from '@clinic-os/db/crypto';
import {
  drugListChanges,
  DrugListRowSchema,
  drugReviewSheet,
  listDrugLists,
  SaltSignatureSchema,
  sendDrugCommand,
  type DrugCommand,
  type DrugCommandResult,
} from '@clinic-os/db/drugs';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import { sql } from 'drizzle-orm';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { writeAudit, type AuditEntry } from './audit';
import {
  fail,
  handleError,
  needControlDb,
  needDefaultPatientDb,
  UuidSchema,
  type AdminDeps,
  type AdminRouter,
  type C,
} from './shared';

/** Rows in one upload call. A full list is about twenty calls. */
const MAX_ROWS = 5000;
const MAX_BODY_BYTES = 8_000_000;

const count = z.number().int().max(1_000_000);
const StartSchema = z.strictObject({
  /** The release date of the list. A date, so History can show it. */
  release: z.iso.date(),
  brand_count: count.min(1),
  left_out_count: count.min(0),
});
const RowsSchema = z.strictObject({ rows: z.array(DrugListRowSchema).min(1).max(MAX_ROWS) });
/** `expected_active` is the list that was live when the changes were shown. */
const ActivateSchema = z.strictObject({ expected_active: UuidSchema.nullable() });
const SignSchema = z.strictObject({
  pharmacist_name: z.string().trim().min(3).max(120),
  pharmacist_reg_no: z.string().trim().min(3).max(60),
  signed_on: z.iso.date().refine((d) => d <= todayInIndia(), 'in the future'),
  rows: z
    .array(SaltSignatureSchema)
    .min(1)
    .max(3000)
    .refine((rows) => new Set(rows.map((r) => r.salt)).size === rows.length, 'twice in the sheet'),
});

const todayInIndia = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

class Refused extends Error {
  constructor(readonly result: DrugCommandResult) {
    super(result.code ?? 'refused');
  }
}

const WORDS: Record<string, string> = {
  NOT_FOUND: 'That list is no longer there. Open the page again.',
  WRONG_STATE: 'That list can no longer be used for this. Open the page again.',
  INCOMPLETE: 'The upload is not complete. Upload the list again.',
  CHANGED_MEANWHILE: 'Someone else changed the medicine list. Open the page again.',
};

function handleListError(c: C, err: unknown): Response {
  if (!(err instanceof Refused)) return handleError(c, err);
  const { code = 'WRONG_STATE', names = [] } = err.result;
  if (code === 'UNKNOWN_SUBSTANCE') {
    const text = `Nothing was saved. The medicine list has no substance with these names: ${names.join('; ')}`;
    return fail(c, 400, code, text);
  }
  if (code === 'NOT_A_MAIN_SUBSTANCE') {
    const text = `Nothing was saved. These are given as the main name of a medicine, but point to another one themselves: ${names.join('; ')}`;
    return fail(c, 400, code, text);
  }
  return fail(c, code === 'NOT_FOUND' ? 404 : 409, code, WORDS[code] ?? 'Nothing was saved');
}

/** Writes the history row, then sends the signed command. Neither is saved without the other. */
async function run(
  c: C,
  deps: AdminDeps,
  actorId: string,
  command: DrugCommand,
  audit: Omit<AuditEntry, 'actorId'>,
): Promise<DrugCommandResult> {
  const control = needControlDb(c);
  const patient = needDefaultPatientDb(c);
  const key = deps.getEncryptionKey(c);
  if (!key) throw new Error('the signing key is not set');
  const keys = await importClinicDbKeys(key);
  return withUser(control, { userId: actorId }, async (tx) => {
    // Making a list live takes a while, and this transaction waits for it. The server ends one that
    // waits 60 seconds (infra/server/setup.sh), which would lose the history row of a live list.
    if (command.action === 'activate') {
      await tx.execute(sql`SET LOCAL idle_in_transaction_session_timeout = '5min'`);
    }
    await writeAudit(tx, { ...audit, actorId });
    return withUser(patient, { userId: actorId }, async (patientTx) => {
      const result = await sendDrugCommand(patientTx, keys, actorId, command);
      if (!result.ok) throw new Refused(result);
      return result;
    });
  });
}

const bodyOf = (c: C) => c.req.json().catch(() => ({}));
const LISTS = '/api/admin/system/drugs/lists';

export function registerDrugListRoutes(r: AdminRouter, deps: AdminDeps): void {
  const limited = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ ok: false, code: 'FILE_TOO_LARGE', error: 'This is too large' }, 413),
  });

  r.get(LISTS, async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const lists = await withUser(needDefaultPatientDb(c), { userId }, listDrugLists);
      return c.json({ ok: true, lists });
    } catch (err) {
      return handleListError(c, err);
    }
  });

  r.get(`${LISTS}/:id/changes`, async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const id = UuidSchema.parse(c.req.param('id'));
      const changes = await withUser(needDefaultPatientDb(c), { userId }, async (tx) => {
        const list = (await listDrugLists(tx)).find((l) => l.id === id);
        // Only a list that could go live has something to compare. null = there is none.
        if (!list || !['ready', 'previous'].includes(list.status)) return null;
        return drugListChanges(tx, id);
      });
      return c.json({ ok: true, changes });
    } catch (err) {
      return handleListError(c, err);
    }
  });

  r.post(LISTS, async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const body = StartSchema.parse(await bodyOf(c));
      const list_id = crypto.randomUUID();
      await run(
        c,
        deps,
        userId,
        { action: 'start', list_id, ...body },
        {
          action: 'medicines.upload_started',
          target: `drug_list:${list_id}`,
          before: null,
          after: { release: body.release, brands: body.brand_count, left_out: body.left_out_count },
        },
      );
      return c.json({ ok: true, id: list_id });
    } catch (err) {
      return handleListError(c, err);
    }
  });

  r.post(`${LISTS}/:id/rows`, limited, async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const list_id = UuidSchema.parse(c.req.param('id'));
      const { rows } = RowsSchema.parse(await bodyOf(c));
      await run(
        c,
        deps,
        userId,
        { action: 'rows', list_id, rows },
        {
          action: 'medicines.part_uploaded',
          target: `drug_list:${list_id}`,
          before: null,
          after: { brands: rows.length },
        },
      );
      return c.json({ ok: true });
    } catch (err) {
      return handleListError(c, err);
    }
  });

  r.post(`${LISTS}/:id/ready`, async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const list_id = UuidSchema.parse(c.req.param('id'));
      await run(
        c,
        deps,
        userId,
        { action: 'ready', list_id },
        {
          action: 'medicines.uploaded',
          target: `drug_list:${list_id}`,
          before: { status: 'loading' },
          after: { status: 'ready' },
        },
      );
      return c.json({ ok: true });
    } catch (err) {
      return handleListError(c, err);
    }
  });

  r.post(`${LISTS}/:id/activate`, async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const list_id = UuidSchema.parse(c.req.param('id'));
      const { expected_active } = ActivateSchema.parse(await bodyOf(c));
      const lists = await withUser(needDefaultPatientDb(c), { userId }, listDrugLists);
      const releaseOf = (id: string | null) => lists.find((l) => l.id === id)?.release ?? null;
      await run(
        c,
        deps,
        userId,
        { action: 'activate', list_id, expected_active },
        {
          action: 'medicines.list_activated',
          target: `drug_list:${list_id}`,
          before: { live_list: releaseOf(expected_active) },
          after: { live_list: releaseOf(list_id) },
          details: { list_before: expected_active },
        },
      );
      return c.json({ ok: true });
    } catch (err) {
      return handleListError(c, err);
    }
  });

  r.delete(`${LISTS}/:id`, async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const list_id = UuidSchema.parse(c.req.param('id'));
      await run(
        c,
        deps,
        userId,
        { action: 'discard', list_id },
        {
          action: 'medicines.upload_discarded',
          target: `drug_list:${list_id}`,
          before: { uploaded: true },
          after: null,
        },
      );
      return c.json({ ok: true });
    } catch (err) {
      return handleListError(c, err);
    }
  });

  r.get('/api/admin/system/drugs/review-sheet', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const rows = await withUser(needDefaultPatientDb(c), { userId }, (tx) => drugReviewSheet(tx));
      return c.json({ ok: true, rows });
    } catch (err) {
      return handleListError(c, err);
    }
  });

  r.post('/api/admin/system/drugs/reviews', limited, async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const body = SignSchema.parse(await bodyOf(c));
      const result = await run(
        c,
        deps,
        userId,
        { action: 'sign', ...body },
        {
          // Who signed is in the medicine database. History names no person outside the team.
          action: 'medicines.review_saved',
          target: 'drug_review',
          before: null,
          after: { substances: body.rows.length, signed_on: body.signed_on },
        },
      );
      return c.json({ ok: true, signed: result.signed ?? 0 });
    } catch (err) {
      return handleListError(c, err);
    }
  });
}
