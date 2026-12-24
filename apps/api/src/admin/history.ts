// History: every recorded admin change, with filters and a CSV file (T-070). Super Admin only.
import { withUser, type Tx } from '@clinic-os/db/client';
import { adminInvites, clinics, docks, platformAuditEvents, users } from '@clinic-os/db/schema';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import { and, asc, desc, eq, inArray, isNotNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { actionsInGroup, HISTORY_ACTIONS, HISTORY_GROUPS } from './history-actions';
import { handleError, needControlDb, UuidSchema, type AdminRouter, type C } from './shared';

const PAGE_SIZE = 20;
const EXPORT_LIMIT = 5000;

const DaySchema = z.iso.date();
const FilterSchema = z.object({
  group: z.enum(HISTORY_GROUPS).optional(),
  person: UuidSchema.optional(),
  /** Days in India, both included. */
  from: DaySchema.optional(),
  to: DaySchema.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
type Filter = z.infer<typeof FilterSchema>;

interface HistoryItem {
  id: string;
  at: string;
  who: string;
  who_email: string | null;
  action: string;
  what: string;
  /** The clinic, plan, person or connection it was done to. */
  where: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

function readFilter(c: C): Filter {
  const given = Object.entries(c.req.query()).filter(([, value]) => value !== '');
  return FilterSchema.parse(Object.fromEntries(given));
}

function conditions(f: Filter): SQL | undefined {
  const at = platformAuditEvents.created_at;
  return and(
    f.group ? inArray(platformAuditEvents.action, actionsInGroup(f.group)) : undefined,
    f.person ? eq(platformAuditEvents.actor_user_id, f.person) : undefined,
    f.from ? sql`${at} >= (${f.from}::date::timestamp AT TIME ZONE 'Asia/Kolkata')` : undefined,
    f.to ? sql`${at} < ((${f.to}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')` : undefined,
  );
}

const asValues = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

async function readHistory(tx: Tx, f: Filter, limit: number, offset: number) {
  const rows = await tx
    .select({
      id: platformAuditEvents.id,
      at: platformAuditEvents.created_at,
      who: users.full_name,
      who_email: users.email,
      action: platformAuditEvents.action,
      target: platformAuditEvents.target,
      metadata: platformAuditEvents.metadata,
    })
    .from(platformAuditEvents)
    .leftJoin(users, eq(users.id, platformAuditEvents.actor_user_id))
    .where(conditions(f))
    .orderBy(desc(platformAuditEvents.created_at), desc(platformAuditEvents.id))
    .limit(limit)
    .offset(offset);

  // Targets hold ids. Turn them into names for the reader.
  const idsOf = (prefix: string) => [
    ...new Set(
      rows
        .filter((row) => row.target.startsWith(prefix))
        .map((row) => row.target.slice(prefix.length))
        .filter((id) => UuidSchema.safeParse(id).success),
    ),
  ];
  const names = new Map<string, string>();
  const clinicIds = idsOf('clinic:');
  if (clinicIds.length > 0) {
    const found = await tx
      .select({ id: clinics.id, name: clinics.name })
      .from(clinics)
      .where(inArray(clinics.id, clinicIds));
    for (const row of found) names.set(`clinic:${row.id}`, row.name);
  }
  const adminIds = idsOf('admin:');
  if (adminIds.length > 0) {
    const found = await tx
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(inArray(users.id, adminIds));
    for (const row of found) names.set(`admin:${row.id}`, row.email);
  }
  const inviteIds = idsOf('admin_invite:');
  if (inviteIds.length > 0) {
    const found = await tx
      .select({ id: adminInvites.id, email: adminInvites.email })
      .from(adminInvites)
      .where(inArray(adminInvites.id, inviteIds));
    for (const row of found) names.set(`admin_invite:${row.id}`, row.email);
  }
  const dockNames = new Map(
    (await tx.select({ id: docks.id, name: docks.name }).from(docks)).map((d) => [d.id, d.name]),
  );

  return rows.map((row): HistoryItem => {
    const { dock_id: dockId, plan_key: planKey } = row.metadata;
    const place =
      names.get(row.target) ?? (typeof planKey === 'string' ? `plan:${planKey}` : row.target);
    const feature = typeof dockId === 'string' ? (dockNames.get(dockId) ?? dockId) : null;
    return {
      id: row.id,
      at: row.at,
      who: row.who ?? 'System',
      who_email: row.who_email,
      action: row.action,
      what: HISTORY_ACTIONS[row.action]?.label ?? row.action,
      where: feature ? `${place}, ${feature}` : place,
      before: asValues(row.metadata.before),
      after: asValues(row.metadata.after),
    };
  });
}

/** Spreadsheets run a cell that starts with one of these as a formula. */
function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

const indiaTime = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  dateStyle: 'medium',
  timeStyle: 'medium',
});

function toCsv(items: HistoryItem[], cut: boolean): string {
  const values = (v: Record<string, unknown> | null) => (v ? JSON.stringify(v) : '');
  const lines = [
    ['When (India time)', 'Who', 'Email', 'What', 'Where', 'Before', 'After'],
    ...items.map((i) => [
      indiaTime.format(new Date(i.at)),
      i.who,
      i.who_email ?? '',
      i.what,
      i.where,
      values(i.before),
      values(i.after),
    ]),
  ];
  if (cut) {
    lines.push([
      `Only the newest ${EXPORT_LIMIT} changes are in this file. Choose dates to get older ones.`,
    ]);
  }
  return lines.map((line) => line.map(csvCell).join(',')).join('\r\n');
}

export function registerHistoryRoutes(r: AdminRouter): void {
  r.get('/api/admin/history', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const filter = readFilter(c);
      const result = await withUser(needControlDb(c), { userId }, async (tx) => {
        const offset = (filter.page - 1) * PAGE_SIZE;
        const items = await readHistory(tx, filter, PAGE_SIZE + 1, offset);
        const people = await tx
          .selectDistinct({ user_id: users.id, name: users.full_name, email: users.email })
          .from(platformAuditEvents)
          .innerJoin(users, eq(users.id, platformAuditEvents.actor_user_id))
          .where(isNotNull(platformAuditEvents.actor_user_id))
          .orderBy(asc(users.full_name), asc(users.email));
        return { items: items.slice(0, PAGE_SIZE), has_more: items.length > PAGE_SIZE, people };
      });
      return c.json({ ok: true, page: filter.page, ...result });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.get('/api/admin/history/export', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const filter = readFilter(c);
      const items = await withUser(needControlDb(c), { userId }, (tx) =>
        readHistory(tx, filter, EXPORT_LIMIT + 1, 0),
      );
      const csv = toCsv(items.slice(0, EXPORT_LIMIT), items.length > EXPORT_LIMIT);
      // The mark at the start makes Excel read ₹ and Hindi correctly.
      return c.body(`\uFEFF${csv}`, 200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="soma-history.csv"',
        'cache-control': 'no-store',
      });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
