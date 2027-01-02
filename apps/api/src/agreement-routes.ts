// The clinic's owner reads the agreement, agrees, and gets a copy by email (T-182). In place of a
// printed and signed paper. Only the owner can bind the clinic. Nothing here logs.
import { withClinic, type Tx } from '@clinic-os/db/client';
import { clinicAgreements } from '@clinic-os/db/schema';
import { assertClinicRole } from '@clinic-os/station/auth';
import type { AgreementDocument } from '@clinic-os/station/agreement';
import { desc, eq, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { fail, handleError, needControlDb } from './admin/shared';
import { agreementFacts, agreementMail, buildAgreement } from './agreements';
import type { AuthRouteVariables } from './auth-routes';
import { inviteMailer, type MailResult } from './invite-email';

type C = Context<{ Variables: AuthRouteVariables }>;

const AgreeSchema = z.strictObject({
  request_id: z.uuid(),
  /** The fingerprint of the text on the owner's screen. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  full_name: z.string().trim().min(2).max(120),
  clinic_address: z.string().trim().min(5).max(240),
  agree: z.literal(true),
  /** null when the agreement has no voice box. */
  voice_outside_india: z.boolean().nullable(),
});

const newest = async (tx: Tx) => {
  const [row] = await tx
    .select()
    .from(clinicAgreements)
    .orderBy(desc(clinicAgreements.agreed_at))
    .limit(1);
  return row;
};
type Agreed = NonNullable<Awaited<ReturnType<typeof newest>>>;

/** What the owner sees of their own agreement. The internet address and browser stay in the record. */
const agreedDto = (a: Agreed) => ({
  id: a.id,
  document: a.document,
  sha256: a.sha256,
  email: a.email,
  full_name: a.full_name,
  clinic_address: a.clinic_address,
  voice_outside_india: a.voice_outside_india,
  agreed_at: a.agreed_at,
  copy_emailed_at: a.copy_emailed_at,
});

export function registerAgreementRoutes<E extends { Variables: AuthRouteVariables }>(
  app: Hono<E>,
): void {
  const r = app as unknown as Hono<{ Variables: AuthRouteVariables }>;
  const owner = (c: C) => assertClinicRole(c.get('session') ?? null, ['owner']);

  /** After the agreement is saved: a failed email never undoes it. */
  const emailCopy = async (
    c: C,
    ctx: ReturnType<typeof owner>,
    agreed: Agreed,
  ): Promise<MailResult> => {
    const db = needControlDb(c);
    const mailer = await inviteMailer(c, 'clinic');
    if (!mailer) return 'not_set_up';
    const [row] = await withClinic(db, ctx, (tx) =>
      tx.execute<{ go: boolean }>(sql`SELECT app.start_agreement_copy(${agreed.id}::uuid) AS go`),
    );
    if (!row?.go) return agreed.copy_tries >= 10 ? 'limit' : 'wait';
    try {
      await mailer.provider.sendPlain(
        agreementMail(
          { ...agreed, document: agreed.document as unknown as AgreementDocument },
          mailer.signInAt,
        ),
      );
    } catch {
      return 'failed';
    }
    await withClinic(db, ctx, (tx) =>
      tx.execute(sql`SELECT app.agreement_copy_sent(${agreed.id}::uuid)`),
    ).catch(() => undefined);
    return 'sent';
  };

  r.get('/api/agreement', async (c) => {
    try {
      const ctx = owner(c);
      const session = c.get('session');
      const data = await withClinic(needControlDb(c), ctx, async (tx) => {
        const facts = await agreementFacts(tx, ctx.clinicId);
        const agreed = await newest(tx);
        const built = facts?.request ? await buildAgreement(facts, facts.request) : null;
        return {
          open:
            facts?.request && built
              ? {
                  request_id: facts.request.id,
                  must_agree_first: facts.request.must_agree_first,
                  document: built.document,
                  sha256: built.sha256,
                  clinic_address: facts.clinic.address,
                }
              : null,
          agreed: agreed ? agreedDto(agreed) : null,
        };
      });
      const name = session?.user.full_name ?? '';
      return c.json({
        ok: true,
        ...data,
        me: { full_name: name === 'New user' ? '' : name, email: session?.user.email ?? '' },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/agreement', async (c) => {
    try {
      const ctx = owner(c);
      const body = AgreeSchema.parse(await c.req.json().catch(() => ({})));
      const agreed = await withClinic(needControlDb(c), ctx, async (tx) => {
        const facts = await agreementFacts(tx, ctx.clinicId);
        if (facts?.request?.id !== body.request_id) return null;
        const built = await buildAgreement(facts, facts.request);
        // Agreeing is only to the words that were on the screen.
        if (!built || built.sha256 !== body.sha256) return null;
        if ((built.document.voice !== null) !== (body.voice_outside_india !== null)) return null;
        const [row] = await tx.execute<{ id: string | null }>(sql`
          SELECT app.agree_to_agreement(
            ${body.request_id}::uuid, ${built.dealId}::uuid, ${built.document.version},
            ${JSON.stringify(built.document)}::text::jsonb, ${built.sha256}, ${body.full_name},
            ${body.clinic_address}, ${body.voice_outside_india}::boolean,
            ${c.req.header('cf-connecting-ip')?.trim().slice(0, 64) ?? null},
            ${c.req.header('user-agent')?.slice(0, 400) ?? null}) AS id`);
        if (!row?.id) return null;
        const [saved] = await tx
          .select()
          .from(clinicAgreements)
          .where(eq(clinicAgreements.id, row.id));
        if (!saved) return null;
        const [next] = await tx.execute<{ pay: boolean | null }>(
          sql`SELECT app.agreement_state(${ctx.clinicId}::uuid) = 'payment' AS pay`,
        );
        return { saved, payFirst: next?.pay === true };
      });
      if (!agreed) {
        return fail(
          c,
          409,
          'AGREEMENT_CHANGED',
          'The agreement has changed since you opened it. Read the new one first.',
        );
      }
      const { saved, payFirst } = agreed;
      const mail = await emailCopy(c, ctx, saved).catch(() => 'failed' as const);
      // A new clinic stays closed until its first payment has come in (T-188).
      return c.json({ ok: true, agreed: agreedDto(saved), mail, pay_first: payFirst }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.post('/api/agreement/email', async (c) => {
    try {
      const ctx = owner(c);
      const agreed = await withClinic(needControlDb(c), ctx, newest);
      if (!agreed) return fail(c, 404, 'NOT_FOUND', 'There is no agreement yet');
      return c.json({ ok: true, mail: await emailCopy(c, ctx, agreed) });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
