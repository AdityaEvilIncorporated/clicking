// "Download all data" (T-145): the owner takes a copy of everything the clinic recorded, at any time.
// The browser asks for one page after another and makes the file itself, so a big clinic doesn't hold
// up the small server. Only the clinic's owner may do this, after a fresh code, so that an unlocked
// computer is not enough. Every download is in the activity log before the first record leaves: a
// page is refused without that entry.
import type { Tx } from '@clinic-os/db/client';
import { withClinic } from '@clinic-os/db/client';
import { ClinicDbError } from '@clinic-os/db/router';
import { auditLogs, clinicMemberships, users } from '@clinic-os/db/schema';
import { AuthError, assertClinicRole, assertSignedIn, codeNeeded } from '@clinic-os/station/auth';
import { eq, sql, type SQL } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  EXPORT_PARTS,
  exportFileName,
  exportFiles,
  type ExportFileKind,
  type SheetRow,
} from './clinic-export';
import type { SettingsRouteVariables } from './settings-routes';

type C = Context<{ Variables: SettingsRouteVariables }>;

const PAGE_ROWS = 1000;
/** Also counts downloads that were stopped. */
const MAX_PER_HOUR = 5;
const ACTION = 'clinic.data_exported';

const CursorSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2} [\d:.]+[+-][\d:]+~[0-9a-f-]{36}$/)
  .optional();

class Refused extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 429 | 503,
    readonly code: string,
    message: string,
    readonly extra: Record<string, string> = {},
  ) {
    super(message);
  }
}

function handleError(c: C, err: unknown): Response {
  if (err instanceof Refused) {
    return c.json({ ok: false, code: err.code, error: err.message, ...err.extra }, err.status);
  }
  if (err instanceof AuthError) {
    return c.json({ ok: false, code: err.code, error: err.message }, err.status);
  }
  if (err instanceof ClinicDbError) {
    const error = 'You do not have access to this clinic';
    return c.json({ ok: false, code: 'FORBIDDEN', error }, 403);
  }
  return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Unexpected server error' }, 500);
}

function ownerOf(c: C) {
  const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
  const dbs = c.get('dbs');
  if (!dbs) throw new Refused(503, 'DB_NOT_CONFIGURED', 'Database is not configured');
  return { ctx, dbs };
}

/** Reads for a download that this person started, with the records of switched-off features. */
async function readExport<T>(c: C, read: (tx: Tx, clinicId: string) => Promise<T>): Promise<T> {
  const { ctx, dbs } = ownerOf(c);
  const id = z.uuid().safeParse(c.req.query('export'));
  if (!id.success) throw new Refused(400, 'VALIDATION_ERROR', 'Start the download first');
  return dbs.clinicDb.withClinic(ctx, async (tx) => {
    const started = await tx.execute(sql`
      SELECT 1 FROM audit_logs
       WHERE id = ${id.data}::uuid AND clinic_id = ${ctx.clinicId}::uuid
         AND actor_user_id = ${ctx.userId}::uuid AND action = ${ACTION}
         AND occurred_at > now() - interval '6 hours'`);
    if (started.length === 0) {
      throw new Refused(409, 'EXPORT_NOT_STARTED', 'Start the download again');
    }
    // For this transaction only (patient 0034).
    await tx.execute(sql`SELECT set_config('app.clinic_export', 'on', true)`);
    return read(tx, ctx.clinicId);
  });
}

type Raw = Record<string, unknown>;

/** One page in the order the records were made, and where the next one starts. */
async function page(c: C, tx: Tx, query: SQL): Promise<{ rows: Raw[]; next: string | null }> {
  const cursor = CursorSchema.safeParse(c.req.query('cursor'));
  if (!cursor.success) throw new Refused(400, 'VALIDATION_ERROR', 'Invalid cursor');
  const [time, id] = cursor.data?.split('~') ?? [];
  const after = time ? sql`WHERE (q._at, q._id) > (${time}::timestamptz, ${id}::uuid)` : sql``;
  const rows = await tx.execute<Raw>(sql`
    SELECT q.*, q._at::text AS _time FROM (${query}) q ${after}
     ORDER BY q._at, q._id LIMIT ${PAGE_ROWS}`);
  const last = rows.length === PAGE_ROWS ? rows[rows.length - 1] : undefined;
  return { rows: [...rows], next: last ? `${String(last._time)}~${String(last._id)}` : null };
}

export function registerClinicExportRoutes<E extends { Variables: SettingsRouteVariables }>(
  app: Hono<E>,
): void {
  const r = app as unknown as Hono<{ Variables: SettingsRouteVariables }>;

  /** Puts the download in the activity log and says what there is to fetch. */
  r.post('/api/clinic-export', async (c) => {
    try {
      const { ctx, dbs } = ownerOf(c);
      const method = codeNeeded(assertSignedIn(c.get('session') ?? null));
      if (method) throw new Refused(403, 'CODE_NEEDED', 'Enter a new code first', { method });
      const [entry] = await dbs.clinicDb.withClinic(ctx, async (tx) => {
        const lately = await tx.execute(sql`
          SELECT 1 FROM audit_logs
           WHERE clinic_id = ${ctx.clinicId}::uuid AND action = ${ACTION}
             AND occurred_at > now() - interval '1 hour'`);
        if (lately.length >= MAX_PER_HOUR) {
          const error = 'All data was downloaded several times in the last hour. Try again later.';
          throw new Refused(429, 'TOO_MANY_DOWNLOADS', error);
        }
        return tx
          .insert(auditLogs)
          .values({
            clinic_id: ctx.clinicId,
            actor_user_id: ctx.userId,
            action: ACTION,
            entity_type: 'clinic',
            entity_id: ctx.clinicId,
            metadata: { format: 'zip' },
          })
          .returning({ id: auditLogs.id });
      });
      const parts = EXPORT_PARTS.map(({ id, title }) => ({ id, title }));
      return c.json({ ok: true, id: entry?.id, parts }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.get('/api/clinic-export/parts/:part', async (c) => {
    try {
      const { ctx, dbs } = ownerOf(c);
      const part = EXPORT_PARTS.find((p) => p.id === c.req.param('part'));
      if (!part) throw new Refused(404, 'NOT_FOUND', 'There is no such part');
      const { rows, next } = await readExport(c, (tx, clinicId) =>
        page(c, tx, part.query(clinicId)),
      );

      // Names live in the control plane, also those of people who have left.
      const names = new Map<unknown, string>();
      if (part.people && rows.length > 0) {
        const staff = await withClinic(dbs.control.db, ctx, (tx) =>
          tx
            .select({ id: users.id, name: users.full_name })
            .from(clinicMemberships)
            .innerJoin(users, eq(users.id, clinicMemberships.user_id))
            .where(eq(clinicMemberships.clinic_id, ctx.clinicId)),
        );
        for (const { id, name } of staff) names.set(id, name);
      }
      const out = rows.flatMap((raw): SheetRow[] => {
        for (const column of part.people ?? []) {
          raw[column] = names.get(raw[column]) ?? raw[column] ?? null;
        }
        if (part.rows) return part.rows(raw);
        return [
          Object.fromEntries(Object.entries(raw).filter(([k]) => !k.startsWith('_'))) as SheetRow,
        ];
      });
      const columns = Object.keys(out[0] ?? {});
      return c.json({
        ok: true,
        columns,
        rows: out.map((row) => columns.map((column) => row[column] ?? null)),
        next,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.get('/api/clinic-export/files', async (c) => {
    try {
      const { rows, next } = await readExport(c, (tx, clinicId) =>
        page(c, tx, exportFiles(clinicId)),
      );
      const files = rows.map((f) => ({
        id: String(f._id),
        name: exportFileName({
          kind: f.kind as ExportFileKind,
          day: String(f.day ?? ''),
          patient: f.patient as string | null,
          id: String(f._id),
          type: String(f.type),
        }),
      }));
      return c.json({ ok: true, files, next });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.get('/api/clinic-export/files/:id', async (c) => {
    try {
      const id = z.uuid().safeParse(c.req.param('id'));
      if (!id.success) throw new Refused(400, 'VALIDATION_ERROR', 'Invalid file id');
      const file = await readExport(c, async (tx, clinicId) => {
        const [row] = await tx.execute<{ key: string }>(
          sql`SELECT q.key FROM (${exportFiles(clinicId)}) q WHERE q._id = ${id.data}::uuid`,
        );
        return row;
      });
      const storage = c.get('storage');
      if (!storage) throw new Refused(503, 'STORAGE_NOT_CONFIGURED', 'File storage is not set up');
      const object = file ? await storage.get(file.key) : null;
      if (!object) throw new Refused(404, 'FILE_NOT_FOUND', 'This file is not saved');
      return new Response(new Uint8Array(object.body), {
        headers: {
          'content-type': 'application/octet-stream',
          'content-disposition': 'attachment',
          'cache-control': 'private, no-store',
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
