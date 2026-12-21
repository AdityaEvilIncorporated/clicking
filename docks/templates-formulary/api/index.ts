import {
  checkMeter,
  clinicTx,
  defineDockApi,
  requireRole,
  sql,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import { manifest } from '../manifest';
import {
  FormularyAddInputSchema,
  IdParamSchema,
  TemplateCreateInputSchema,
  TemplateMedicationSchema,
  TemplateUpdateInputSchema,
  templateToRxDraft,
  type DrugSearchResult,
  type FormularyItem,
  type TemplateFollowUp,
  type TemplateMedication,
  type TemplateRecord,
} from './schemas';

interface TemplateRow {
  [key: string]: unknown;
  id: string;
  clinic_id: string;
  created_by: string | null;
  name: string;
  tag: string;
  chief_complaints: unknown;
  diagnosis: unknown;
  advice: unknown;
  medications: unknown;
  follow_up: unknown;
  use_count: number;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

interface FormularyRow {
  [key: string]: unknown;
  id: string;
  drug_id: string;
  brand_name: string;
  generic_salt: string;
  strength: string | null;
  dosage_form: string | null;
  schedule: 'H' | 'H1' | 'X' | null;
  use_count: number;
  last_used_at: string | null;
}

interface DrugRow {
  [key: string]: unknown;
  id: string;
  brand_name: string;
  generic_salt: string;
  strength: string | null;
  dosage_form: string | null;
  schedule: 'H' | 'H1' | 'X' | null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function asMedicationArray(value: unknown): TemplateMedication[] {
  if (!Array.isArray(value)) return [];
  const out: TemplateMedication[] = [];
  for (const item of value) {
    const parsed = TemplateMedicationSchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

function asFollowUp(value: unknown): TemplateFollowUp | null {
  if (!value || typeof value !== 'object') return null;
  const obj = value as { after_days?: unknown; condition?: unknown };
  const after_days =
    typeof obj.after_days === 'number' && Number.isInteger(obj.after_days) ? obj.after_days : null;
  const condition = typeof obj.condition === 'string' && obj.condition.trim() !== '' ? obj.condition : null;
  if (after_days === null && condition === null) return null;
  return { after_days, condition };
}

function mapTemplateRow(row: TemplateRow): TemplateRecord {
  return {
    id: row.id,
    clinic_id: row.clinic_id,
    created_by: row.created_by,
    name: row.name,
    tag: row.tag,
    chief_complaints: asStringArray(row.chief_complaints),
    diagnosis: asStringArray(row.diagnosis),
    advice: asStringArray(row.advice),
    medications: asMedicationArray(row.medications),
    follow_up: asFollowUp(row.follow_up),
    use_count: row.use_count,
    last_used_at: row.last_used_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function mapFormularyRow(row: FormularyRow): FormularyItem {
  return {
    id: row.id,
    drug_id: row.drug_id,
    brand_name: row.brand_name,
    generic_salt: row.generic_salt,
    strength: row.strength,
    dosage_form: row.dosage_form,
    schedule: row.schedule,
    use_count: row.use_count,
    last_used_at: row.last_used_at,
  };
}

function mapDrugRow(row: DrugRow): DrugSearchResult {
  return {
    id: row.id,
    brand_name: row.brand_name,
    generic_salt: row.generic_salt,
    strength: row.strength,
    dosage_form: row.dosage_form,
    schedule: row.schedule,
  };
}

function clampCloneName(name: string): string {
  const suffix = ' (Copy)';
  if (name.length + suffix.length <= 120) return `${name}${suffix}`;
  return `${name.slice(0, 120 - suffix.length)}${suffix}`;
}

export function createTemplatesFormularyApi() {
  return defineDockApi(manifest, (r) => {
    r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

    // ───────────── Templates CRUD ─────────────

    r.get('/templates', requireRole('owner', 'doctor', 'nurse'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const tag = (c.req.query('tag') ?? '').trim();
      const q = (c.req.query('q') ?? '').trim();
      const likePattern = q ? `%${q}%` : '';

      const rows = await clinicTx(c, (tx) =>
        tx.execute<TemplateRow>(sql`
          SELECT id,
                 clinic_id,
                 created_by,
                 name,
                 tag,
                 chief_complaints,
                 diagnosis,
                 advice,
                 medications,
                 follow_up,
                 use_count,
                 last_used_at::text AS last_used_at,
                 created_at::text AS created_at,
                 updated_at::text AS updated_at
            FROM dk_templates_formulary_templates
           WHERE clinic_id = ${ctx.clinicId}::uuid
             AND (${tag} = '' OR lower(tag) = lower(${tag}))
             AND (${likePattern} = '' OR name ILIKE ${likePattern} OR tag ILIKE ${likePattern})
           ORDER BY use_count DESC, updated_at DESC, name ASC
        `),
      );

      const templates = rows.map(mapTemplateRow);
      return c.json({ ok: true, templates, count: templates.length });
    });

    r.get('/templates/:id', requireRole('owner', 'doctor', 'nurse'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const parsedId = IdParamSchema.safeParse(c.req.param('id'));
      if (!parsedId.success) return c.json({ error: 'invalid_id' }, 400);

      const [row] = await clinicTx(c, (tx) =>
        tx.execute<TemplateRow>(sql`
          SELECT id,
                 clinic_id,
                 created_by,
                 name,
                 tag,
                 chief_complaints,
                 diagnosis,
                 advice,
                 medications,
                 follow_up,
                 use_count,
                 last_used_at::text AS last_used_at,
                 created_at::text AS created_at,
                 updated_at::text AS updated_at
            FROM dk_templates_formulary_templates
           WHERE clinic_id = ${ctx.clinicId}::uuid
             AND id = ${parsedId.data}::uuid
           LIMIT 1
        `),
      );

      if (!row) return c.json({ error: 'template_not_found' }, 404);
      return c.json({ ok: true, template: mapTemplateRow(row) });
    });

    r.post(
      '/templates',
      requireRole('owner', 'doctor'),
      checkMeter(manifest, 'templates_created'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

        const body = TemplateCreateInputSchema.safeParse(await c.req.json().catch(() => null));
        if (!body.success) return c.json({ error: 'invalid_body' }, 400);

        const data = body.data;
        const row = await clinicTx(c, async (tx) => {
          const [created] = await tx.execute<TemplateRow>(sql`
            INSERT INTO dk_templates_formulary_templates (
              clinic_id,
              created_by,
              name,
              tag,
              chief_complaints,
              diagnosis,
              advice,
              medications,
              follow_up
            )
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              ${data.name},
              ${data.tag},
              ${JSON.stringify(data.chief_complaints)}::text::jsonb,
              ${JSON.stringify(data.diagnosis)}::text::jsonb,
              ${JSON.stringify(data.advice)}::text::jsonb,
              ${JSON.stringify(data.medications)}::text::jsonb,
              ${data.follow_up ? JSON.stringify(data.follow_up) : null}::text::jsonb
            )
            RETURNING id,
                      clinic_id,
                      created_by,
                      name,
                      tag,
                      chief_complaints,
                      diagnosis,
                      advice,
                      medications,
                      follow_up,
                      use_count,
                      last_used_at::text AS last_used_at,
                      created_at::text AS created_at,
                      updated_at::text AS updated_at
          `);
          if (!created) throw new Error('insert template returned no row');

          await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              'template.created',
              'template',
              ${created.id}::uuid,
              ${JSON.stringify({ med_count: data.medications.length })}::text::jsonb
            )
          `);
          return created;
        });

        return c.json({ ok: true, template: mapTemplateRow(row) }, 201);
      },
    );

    r.put('/templates/:id', requireRole('owner', 'doctor'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const parsedId = IdParamSchema.safeParse(c.req.param('id'));
      if (!parsedId.success) return c.json({ error: 'invalid_id' }, 400);

      const body = TemplateUpdateInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: 'invalid_body' }, 400);

      const patch = body.data;
      const updated = await clinicTx(c, async (tx) => {
        const [existing] = await tx.execute<TemplateRow>(sql`
          SELECT id,
                 clinic_id,
                 created_by,
                 name,
                 tag,
                 chief_complaints,
                 diagnosis,
                 advice,
                 medications,
                 follow_up,
                 use_count,
                 last_used_at::text AS last_used_at,
                 created_at::text AS created_at,
                 updated_at::text AS updated_at
            FROM dk_templates_formulary_templates
           WHERE clinic_id = ${ctx.clinicId}::uuid
             AND id = ${parsedId.data}::uuid
           LIMIT 1
        `);
        if (!existing) return null;

        const current = mapTemplateRow(existing);
        const nextName = patch.name ?? current.name;
        const nextTag = patch.tag ?? current.tag;
        const nextComplaints = patch.chief_complaints ?? current.chief_complaints;
        const nextDiagnosis = patch.diagnosis ?? current.diagnosis;
        const nextAdvice = patch.advice ?? current.advice;
        const nextMeds = patch.medications ?? current.medications;
        const nextFollowUp =
          patch.follow_up !== undefined ? patch.follow_up : current.follow_up;

        const [row] = await tx.execute<TemplateRow>(sql`
          UPDATE dk_templates_formulary_templates
             SET name = ${nextName},
                 tag = ${nextTag},
                 chief_complaints = ${JSON.stringify(nextComplaints)}::text::jsonb,
                 diagnosis = ${JSON.stringify(nextDiagnosis)}::text::jsonb,
                 advice = ${JSON.stringify(nextAdvice)}::text::jsonb,
                 medications = ${JSON.stringify(nextMeds)}::text::jsonb,
                 follow_up = ${nextFollowUp ? JSON.stringify(nextFollowUp) : null}::text::jsonb,
                 updated_at = now()
           WHERE clinic_id = ${ctx.clinicId}::uuid
             AND id = ${parsedId.data}::uuid
           RETURNING id,
                     clinic_id,
                     created_by,
                     name,
                     tag,
                     chief_complaints,
                     diagnosis,
                     advice,
                     medications,
                     follow_up,
                     use_count,
                     last_used_at::text AS last_used_at,
                     created_at::text AS created_at,
                     updated_at::text AS updated_at
        `);
        if (!row) return null;

        await tx.execute(sql`
          INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
          VALUES (
            ${ctx.clinicId}::uuid,
            ${ctx.userId}::uuid,
            'template.updated',
            'template',
            ${row.id}::uuid,
            ${JSON.stringify({ med_count: nextMeds.length })}::text::jsonb
          )
        `);
        return row;
      });

      if (!updated) return c.json({ error: 'template_not_found' }, 404);
      return c.json({ ok: true, template: mapTemplateRow(updated) });
    });

    r.post(
      '/templates/:id/clone',
      requireRole('owner', 'doctor'),
      checkMeter(manifest, 'templates_created'),
      async (c) => {
        const ctx = c.get('clinic');
        if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

        const parsedId = IdParamSchema.safeParse(c.req.param('id'));
        if (!parsedId.success) return c.json({ error: 'invalid_id' }, 400);

        const cloned = await clinicTx(c, async (tx) => {
          const [existing] = await tx.execute<TemplateRow>(sql`
            SELECT id,
                   clinic_id,
                   created_by,
                   name,
                   tag,
                   chief_complaints,
                   diagnosis,
                   advice,
                   medications,
                   follow_up,
                   use_count,
                   last_used_at::text AS last_used_at,
                   created_at::text AS created_at,
                   updated_at::text AS updated_at
              FROM dk_templates_formulary_templates
             WHERE clinic_id = ${ctx.clinicId}::uuid
               AND id = ${parsedId.data}::uuid
             LIMIT 1
          `);
          if (!existing) return null;

          const current = mapTemplateRow(existing);
          const cloneName = clampCloneName(current.name);
          const [row] = await tx.execute<TemplateRow>(sql`
            INSERT INTO dk_templates_formulary_templates (
              clinic_id,
              created_by,
              name,
              tag,
              chief_complaints,
              diagnosis,
              advice,
              medications,
              follow_up,
              use_count
            )
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              ${cloneName},
              ${current.tag},
              ${JSON.stringify(current.chief_complaints)}::text::jsonb,
              ${JSON.stringify(current.diagnosis)}::text::jsonb,
              ${JSON.stringify(current.advice)}::text::jsonb,
              ${JSON.stringify(current.medications)}::text::jsonb,
              ${current.follow_up ? JSON.stringify(current.follow_up) : null}::text::jsonb,
              0
            )
            RETURNING id,
                      clinic_id,
                      created_by,
                      name,
                      tag,
                      chief_complaints,
                      diagnosis,
                      advice,
                      medications,
                      follow_up,
                      use_count,
                      last_used_at::text AS last_used_at,
                      created_at::text AS created_at,
                      updated_at::text AS updated_at
          `);
          if (!row) return null;

          await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              'template.cloned',
              'template',
              ${row.id}::uuid,
              ${JSON.stringify({ source_template_id: current.id })}::text::jsonb
            )
          `);
          return row;
        });

        if (!cloned) return c.json({ error: 'template_not_found' }, 404);
        return c.json({ ok: true, template: mapTemplateRow(cloned) }, 201);
      },
    );

    r.delete('/templates/:id', requireRole('owner', 'doctor'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const parsedId = IdParamSchema.safeParse(c.req.param('id'));
      if (!parsedId.success) return c.json({ error: 'invalid_id' }, 400);

      const deleted = await clinicTx(c, async (tx) => {
        const [row] = await tx.execute<{ id: string }>(sql`
          DELETE FROM dk_templates_formulary_templates
           WHERE clinic_id = ${ctx.clinicId}::uuid
             AND id = ${parsedId.data}::uuid
           RETURNING id
        `);
        if (!row) return null;

        await tx.execute(sql`
          INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
          VALUES (
            ${ctx.clinicId}::uuid,
            ${ctx.userId}::uuid,
            'template.deleted',
            'template',
            ${row.id}::uuid,
            '{}'::jsonb
          )
        `);
        return row.id;
      });

      if (!deleted) return c.json({ error: 'template_not_found' }, 404);
      return c.json({ ok: true, id: deleted });
    });

    r.post('/templates/:id/apply', requireRole('owner', 'doctor'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const parsedId = IdParamSchema.safeParse(c.req.param('id'));
      if (!parsedId.success) return c.json({ error: 'invalid_id' }, 400);

      const applied = await clinicTx(c, async (tx) => {
        const [row] = await tx.execute<TemplateRow>(sql`
          UPDATE dk_templates_formulary_templates
             SET use_count = use_count + 1,
                 last_used_at = now(),
                 updated_at = now()
           WHERE clinic_id = ${ctx.clinicId}::uuid
             AND id = ${parsedId.data}::uuid
           RETURNING id,
                     clinic_id,
                     created_by,
                     name,
                     tag,
                     chief_complaints,
                     diagnosis,
                     advice,
                     medications,
                     follow_up,
                     use_count,
                     last_used_at::text AS last_used_at,
                     created_at::text AS created_at,
                     updated_at::text AS updated_at
        `);
        if (!row) return null;

        await tx.execute(sql`
          INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
          VALUES (
            ${ctx.clinicId}::uuid,
            ${ctx.userId}::uuid,
            'template.applied',
            'template',
            ${row.id}::uuid,
            ${JSON.stringify({ use_count: row.use_count })}::text::jsonb
          )
        `);
        return row;
      });

      if (!applied) return c.json({ error: 'template_not_found' }, 404);
      const template = mapTemplateRow(applied);
      const draft = templateToRxDraft(template);
      return c.json({
        ok: true,
        template_id: template.id,
        template_name: template.name,
        use_count: template.use_count,
        draft,
      });
    });

    // ───────────── Doctor Personal Formulary ─────────────

    r.get('/formulary', requireRole('owner', 'doctor', 'nurse'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const q = (c.req.query('q') ?? '').trim();
      const likePattern = q ? `%${q}%` : '';

      const rows = await clinicTx(c, (tx) =>
        tx.execute<FormularyRow>(sql`
          SELECT f.id,
                 f.drug_id,
                 d.brand_name,
                 d.generic_salt,
                 d.strength,
                 d.dosage_form,
                 d.schedule,
                 f.use_count,
                 f.last_used_at::text AS last_used_at
            FROM doctor_formulary f
            JOIN drugs_master d
              ON d.id = f.drug_id
           WHERE f.clinic_id = ${ctx.clinicId}::uuid
             AND f.doctor_id = ${ctx.userId}::uuid
             AND (
               ${likePattern} = ''
               OR d.brand_name ILIKE ${likePattern}
               OR d.generic_salt ILIKE ${likePattern}
             )
           ORDER BY f.use_count DESC, d.brand_name ASC
        `),
      );

      const items = rows.map(mapFormularyRow);
      return c.json({ ok: true, items, count: items.length });
    });

    r.get('/formulary/search', requireRole('owner', 'doctor', 'nurse'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const q = (c.req.query('q') ?? '').trim();
      const likePattern = q ? `%${q}%` : '';

      const rows = await clinicTx(c, (tx) =>
        tx.execute<DrugRow>(sql`
          SELECT id,
                 brand_name,
                 generic_salt,
                 strength,
                 dosage_form,
                 schedule
            FROM drugs_master
           WHERE (${likePattern} = '' OR brand_name ILIKE ${likePattern} OR generic_salt ILIKE ${likePattern})
           ORDER BY (clinic_id IS NOT NULL) DESC, brand_name ASC
           LIMIT 20
        `),
      );

      const drugs = rows.map(mapDrugRow);
      return c.json({ ok: true, drugs });
    });

    r.post('/formulary', requireRole('owner', 'doctor'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const body = FormularyAddInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: 'invalid_body' }, 400);

      const item = await clinicTx(c, async (tx) => {
        const [drug] = await tx.execute<DrugRow>(sql`
          SELECT id, brand_name, generic_salt, strength, dosage_form, schedule
            FROM drugs_master
           WHERE id = ${body.data.drug_id}::uuid
           LIMIT 1
        `);
        if (!drug) return null;

        const [saved] = await tx.execute<{
          id: string;
          drug_id: string;
          use_count: number;
          last_used_at: string | null;
        }>(sql`
          INSERT INTO doctor_formulary (clinic_id, doctor_id, drug_id, use_count)
          VALUES (${ctx.clinicId}::uuid, ${ctx.userId}::uuid, ${drug.id}::uuid, 0)
          ON CONFLICT (clinic_id, doctor_id, drug_id) DO UPDATE
            SET use_count = doctor_formulary.use_count
          RETURNING id, drug_id, use_count, last_used_at::text AS last_used_at
        `);
        if (!saved) return null;

        await tx.execute(sql`
          INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
          VALUES (
            ${ctx.clinicId}::uuid,
            ${ctx.userId}::uuid,
            'formulary.added',
            'drug',
            ${drug.id}::uuid,
            '{}'::jsonb
          )
        `);

        return mapFormularyRow({
          id: saved.id,
          drug_id: saved.drug_id,
          brand_name: drug.brand_name,
          generic_salt: drug.generic_salt,
          strength: drug.strength,
          dosage_form: drug.dosage_form,
          schedule: drug.schedule,
          use_count: saved.use_count,
          last_used_at: saved.last_used_at,
        });
      });

      if (!item) return c.json({ error: 'drug_not_found' }, 404);
      return c.json({ ok: true, item }, 201);
    });

    r.delete('/formulary/:drugId', requireRole('owner', 'doctor'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const parsedDrugId = IdParamSchema.safeParse(c.req.param('drugId'));
      if (!parsedDrugId.success) return c.json({ error: 'invalid_id' }, 400);

      const removed = await clinicTx(c, async (tx) => {
        const [row] = await tx.execute<{ drug_id: string }>(sql`
          DELETE FROM doctor_formulary
           WHERE clinic_id = ${ctx.clinicId}::uuid
             AND doctor_id = ${ctx.userId}::uuid
             AND drug_id = ${parsedDrugId.data}::uuid
           RETURNING drug_id
        `);
        if (!row) return null;

        await tx.execute(sql`
          INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
          VALUES (
            ${ctx.clinicId}::uuid,
            ${ctx.userId}::uuid,
            'formulary.removed',
            'drug',
            ${row.drug_id}::uuid,
            '{}'::jsonb
          )
        `);
        return row.drug_id;
      });

      if (!removed) return c.json({ error: 'formulary_item_not_found' }, 404);
      return c.json({ ok: true, drug_id: removed });
    });
  });
}

export const api = createTemplatesFormularyApi();

// Port 1: events this dock consumes (empty for templates-formulary).
export const subscriptions: DockSubscriptions = {};
