// The admin's side of the online agreement (T-182): AnAtom's own details, asking a clinic, and what
// it agreed to. Super Admin only, because an agreement holds the price and a person's details.
import { withUser, type Tx } from '@clinic-os/db/client';
import { agreementProvider, clinicAgreements } from '@clinic-os/db/schema';
import { assertSuperAdmin } from '@clinic-os/station/auth';
import { desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { agreementFacts, buildAgreement, missingFor } from '../agreements';
import { writeAudit } from './audit';
import { fail, handleError, needControlDb, UuidSchema, type AdminRouter } from './shared';

const line = (max: number) => z.string().trim().min(1).max(max);
const DetailsSchema = z.strictObject({
  owner_name: line(120),
  address: line(400),
  contact_number: line(40).regex(/^\+?[\d ()-]{8,40}$/),
  email: z.email().max(200),
  courts: line(120),
  support_hours: line(120),
  gstin: z
    .string()
    .regex(/^[0-9A-Z]{15}$/)
    .nullable(),
});
const TermsSchema = z.strictObject({
  price_fixed_months: z.coerce.number().int().min(1).max(60),
  medicine_details_signed: z
    .union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')])
    .default(false),
});
const DEFAULT_TERMS = { price_fixed_months: 12, medicine_details_signed: false };

const MISSING_WORDS = {
  details: 'Fill in AnAtom’s details first',
  price: 'Fill in and save the clinic’s price first',
};

async function view(tx: Tx, clinicId: string, asked?: z.infer<typeof TermsSchema>) {
  const facts = await agreementFacts(tx, clinicId);
  if (!facts) return null;
  const terms = asked ?? facts.request ?? DEFAULT_TERMS;
  const built = await buildAgreement(facts, terms);
  const agreed = await tx
    .select()
    .from(clinicAgreements)
    .where(eq(clinicAgreements.clinic_id, clinicId))
    .orderBy(desc(clinicAgreements.agreed_at));
  return {
    details: facts.provider,
    missing: missingFor(facts),
    /** A new clinic: its owner will have to agree, and pay, before anyone can use it. */
    first: facts.request?.must_agree_first ?? (facts.to_open || facts.to_pay || !facts.has_owner),
    /** Its owner added it, and it is closed already. */
    to_open: facts.to_open,
    request: facts.request && {
      price_fixed_months: facts.request.price_fixed_months,
      medicine_details_signed: facts.request.medicine_details_signed,
      asked_at: facts.request.asked_at,
    },
    /** Exactly what the owner will see with these terms. */
    preview: built?.document ?? null,
    /** The price or features were saved again after the last agreement. */
    deal_changed: agreed[0] ? agreed[0].deal_id !== facts.deal?.id : false,
    agreed,
  };
}

export function registerAgreementAdminRoutes(r: AdminRouter): void {
  r.put('/api/admin/agreement-details', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const details = DetailsSchema.parse(await c.req.json().catch(() => ({})));
      await withUser(needControlDb(c), { userId }, async (tx) => {
        const [before] = await tx.select().from(agreementProvider);
        const values = { ...details, updated_by: userId, updated_at: sql`now()` };
        await tx
          .insert(agreementProvider)
          .values(values)
          .onConflictDoUpdate({ target: agreementProvider.id, set: values });
        const changed = (Object.keys(details) as (keyof typeof details)[]).filter(
          (k) => before?.[k] !== details[k],
        );
        await writeAudit(tx, {
          actorId: userId,
          action: 'agreement.details_saved',
          target: 'system:agreement',
          before: null,
          // Which ones, never the person's name or address.
          after: { changed: changed.join(', ') || 'nothing' },
        });
      });
      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });

  const path = '/api/admin/clinics/:id/agreement';

  r.get(path, async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.parse(c.req.param('id'));
      const query = c.req.query();
      const asked = query.price_fixed_months ? TermsSchema.parse(query) : undefined;
      const data = await withUser(needControlDb(c), { userId }, (tx) => view(tx, clinicId, asked));
      if (!data) return fail(c, 404, 'NOT_FOUND', 'Clinic not found');
      return c.json({ ok: true, ...data });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post(path, async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.parse(c.req.param('id'));
      const terms = TermsSchema.parse(await c.req.json().catch(() => ({})));
      const missing = await withUser(needControlDb(c), { userId }, async (tx) => {
        const facts = await agreementFacts(tx, clinicId);
        if (!facts) return 'clinic';
        const gap = missingFor(facts);
        if (gap) return gap;
        await tx.execute(sql`SELECT app.ask_agreement(
          ${clinicId}::uuid, ${terms.price_fixed_months}::integer, ${terms.medicine_details_signed}::boolean)`);
        await writeAudit(tx, {
          actorId: userId,
          action: 'agreement.asked',
          target: `clinic:${clinicId}`,
          before: null,
          after: terms,
        });
        return null;
      });
      if (missing === 'clinic') return fail(c, 404, 'NOT_FOUND', 'Clinic not found');
      if (missing) return fail(c, 409, 'NOT_READY', MISSING_WORDS[missing]);
      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.delete(path, async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const clinicId = UuidSchema.parse(c.req.param('id'));
      const done = await withUser(needControlDb(c), { userId }, async (tx) => {
        const [row] = await tx.execute<{ done: boolean }>(
          sql`SELECT app.withdraw_agreement(${clinicId}::uuid) AS done`,
        );
        if (row?.done) {
          await writeAudit(tx, {
            actorId: userId,
            action: 'agreement.withdrawn',
            target: `clinic:${clinicId}`,
            before: null,
            after: null,
          });
        }
        return row?.done === true;
      });
      if (!done) return fail(c, 409, 'NOT_ASKED', 'The clinic is not being asked any more');
      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
