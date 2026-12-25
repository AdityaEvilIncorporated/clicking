// Drug master search (T-039, Stitch b6).
import { withUser } from '@clinic-os/db/client';
import { aliasPhonetics, drugsMaster, salts } from '@clinic-os/db/schema';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import { and, asc, count, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { handleError, needDefaultPatientDb, type AdminRouter } from './shared';

const DrugSearchQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  schedule: z.enum(['all', 'H', 'H1', 'X', 'otc']).default('all'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}

export function registerDrugsRoutes(r: AdminRouter): void {
  r.get('/api/admin/system/drugs', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const query = DrugSearchQuerySchema.parse({
        q: c.req.query('q'),
        schedule: c.req.query('schedule') ?? 'all',
        page: c.req.query('page') ?? 1,
        pageSize: c.req.query('pageSize') ?? 20,
      });
      const patientDb = needDefaultPatientDb(c);
      const offset = (query.page - 1) * query.pageSize;

      const result = await withUser(patientDb, { userId }, async (tx) => {
        // Strictly global reference rows (clinic_id IS NULL) — zero clinic custom rows or PHI.
        // A brand that is no longer listed is kept for old records, but is not in the list.
        const live = [isNull(drugsMaster.clinic_id), eq(drugsMaster.listed, true)];
        const filters = [...live];
        if (query.schedule === 'otc') {
          filters.push(isNull(drugsMaster.schedule));
        } else if (query.schedule !== 'all') {
          filters.push(eq(drugsMaster.schedule, query.schedule));
        }
        if (query.q && query.q.length > 0) {
          const pattern = `%${escapeLike(query.q)}%`;
          const aliasMatches = tx
            .select({ drug_id: aliasPhonetics.drug_id })
            .from(aliasPhonetics)
            .where(ilike(aliasPhonetics.alias, pattern));
          const searchCond = or(
            ilike(drugsMaster.brand_name, pattern),
            ilike(drugsMaster.generic_salt, pattern),
            ilike(drugsMaster.manufacturer, pattern),
            inArray(drugsMaster.id, aliasMatches),
          );
          if (searchCond) filters.push(searchCond);
        }

        const whereClause = and(...filters);

        const [scheduleRows, saltCountRows, aliasCountRows, totalRows, pageRows] =
          await Promise.all([
            tx
              .select({
                schedule: drugsMaster.schedule,
                total: count(),
              })
              .from(drugsMaster)
              .where(and(...live))
              .groupBy(drugsMaster.schedule),
            tx.select({ total: count() }).from(salts),
            tx
              .select({ total: count() })
              .from(aliasPhonetics)
              .innerJoin(drugsMaster, eq(drugsMaster.id, aliasPhonetics.drug_id))
              .where(and(...live)),
            tx.select({ total: count() }).from(drugsMaster).where(whereClause),
            tx
              .select({
                id: drugsMaster.id,
                brand_name: drugsMaster.brand_name,
                generic_salt: drugsMaster.generic_salt,
                strength: drugsMaster.strength,
                dosage_form: drugsMaster.dosage_form,
                manufacturer: drugsMaster.manufacturer,
                schedule: drugsMaster.schedule,
                source: drugsMaster.source,
                // false = no pharmacist has confirmed the schedule, so an empty one is not "OTC".
                schedule_confirmed: sql<boolean>`NOT 'schedule' = ANY (app.drug_unchecked(${drugsMaster.ingredients}, ${drugsMaster.source}))`,
              })
              .from(drugsMaster)
              .where(whereClause)
              .orderBy(asc(drugsMaster.brand_name), asc(drugsMaster.id))
              .limit(query.pageSize)
              .offset(offset),
          ]);

        const drugIds = pageRows.map((d) => d.id);
        const aliasRows =
          drugIds.length > 0
            ? await tx
                .select({
                  drug_id: aliasPhonetics.drug_id,
                  alias: aliasPhonetics.alias,
                })
                .from(aliasPhonetics)
                .where(inArray(aliasPhonetics.drug_id, drugIds))
                .orderBy(asc(aliasPhonetics.alias))
            : [];

        const aliasesByDrug = new Map<string, string[]>();
        for (const al of aliasRows) {
          const list = aliasesByDrug.get(al.drug_id) ?? [];
          list.push(al.alias);
          aliasesByDrug.set(al.drug_id, list);
        }

        const scheduleCounts = { H: 0, H1: 0, X: 0, otc: 0 };
        let totalDrugs = 0;
        for (const row of scheduleRows) {
          const n = Number(row.total);
          totalDrugs += n;
          if (row.schedule === 'H') scheduleCounts.H = n;
          else if (row.schedule === 'H1') scheduleCounts.H1 = n;
          else if (row.schedule === 'X') scheduleCounts.X = n;
          else scheduleCounts.otc += n;
        }

        const total = Number(totalRows[0]?.total ?? 0);
        return {
          stats: {
            total_drugs: totalDrugs,
            total_salts: Number(saltCountRows[0]?.total ?? 0),
            total_aliases: Number(aliasCountRows[0]?.total ?? 0),
            schedule_counts: scheduleCounts,
          },
          items: pageRows.map((d) => ({
            ...d,
            aliases: aliasesByDrug.get(d.id) ?? [],
          })),
          page: query.page,
          page_size: query.pageSize,
          total,
          total_pages: Math.max(1, Math.ceil(total / query.pageSize)),
        };
      });

      return c.json({ ok: true, ...result });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
