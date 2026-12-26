import { addCustomBrand, CustomBrandError, UNKNOWN_SALT } from '@clinic-os/db/drugs';
import {
  checkMeter,
  clinicDoctorIds,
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
  UploadConfirmInputSchema,
  templateToRxDraft,
  type DrugSearchResult,
  type FormularyItem,
  type TemplateFollowUp,
  type TemplateMedication,
  type TemplateRecord,
  type UploadCandidate,
  type UploadDoctor,
  type UploadPreviewRow,
} from './schemas';
import {
  makeSampleXlsx,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_ROWS,
  normalizeBrandKey,
  parseMedicineUpload,
  parseOptionalIngredients,
  SAMPLE_CSV,
} from './upload-parser';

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
  const condition =
    typeof obj.condition === 'string' && obj.condition.trim() !== '' ? obj.condition : null;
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

class UploadAbortError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    readonly code: string,
  ) {
    super(code);
    this.name = 'UploadAbortError';
  }
}

interface ExactDrugRow extends DrugRow {
  clinic_id: string | null;
  brand_key: string;
  listed: boolean;
  source: string;
  ingredients: unknown;
  unchecked: unknown;
}

interface SimilarDrugRow extends DrugRow {
  query_key: string;
  clinic_id: string | null;
}

function toUploadCandidate(row: {
  id: string;
  brand_name: string;
  generic_salt: string;
  strength: string | null;
  dosage_form: string | null;
  schedule: 'H' | 'H1' | 'X' | null;
  clinic_id: string | null;
}): UploadCandidate {
  return {
    id: row.id,
    brand_name: row.brand_name,
    generic_salt: row.generic_salt,
    strength: row.strength,
    dosage_form: row.dosage_form,
    schedule: row.schedule,
    is_clinic_custom: row.clinic_id !== null,
  };
}

/** The file names a salt that the listed medicine of the same name does not have. */
function saltDiffers(fileSalt: string | null, row: ExactDrugRow): boolean {
  if (!fileSalt || row.clinic_id !== null || !Array.isArray(row.ingredients)) return false;
  const key = (s: string) => normalizeBrandKey(s);
  const listed = new Set(row.ingredients.map((i: { salt?: unknown }) => key(String(i.salt ?? ''))));
  if (listed.size === 0) return false;
  const given = parseOptionalIngredients(fileSalt, null).ingredients.map((i) => key(i.salt));
  return given.length !== listed.size || given.some((s) => !listed.has(s));
}

function isRowNotChecked(row: ExactDrugRow): boolean {
  const noIngredients = !Array.isArray(row.ingredients) || row.ingredients.length === 0;
  const unknownSalt = row.generic_salt.trim().toLowerCase() === UNKNOWN_SALT.toLowerCase();
  const hasUnchecked = Array.isArray(row.unchecked) && row.unchecked.length > 0;
  return noIngredients || unknownSalt || hasUnchecked;
}

const UPLOAD_FORM_OVERHEAD_BYTES = 64 * 1024;
/**
 * Looking for similar names among 94,000 takes about 17 ms each on a fast machine, and longer on the
 * clinics' small server. So one file has at most this many names that are not in the list.
 */
export const MAX_NAMES_NOT_LISTED = 300;
const SIMILAR_BATCH = 50;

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
        const nextFollowUp = patch.follow_up !== undefined ? patch.follow_up : current.follow_up;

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

    // ───────────── Clinic Medicine Upload (T-146) ─────────────

    r.get('/formulary/upload/doctors', requireRole('owner', 'doctor'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const people = (await c.get('clinicPeople')?.()) ?? [];
      const doctors = await clinicTx(c, async (tx): Promise<UploadDoctor[]> => {
        const doctorIds = await clinicDoctorIds(tx);
        const memberRows = await tx.execute<{ user_id: string; role: string }>(sql`
          SELECT m.user_id, m.role
            FROM app.current_clinic_members() m
           WHERE m.role IN ('owner', 'doctor')
        `);
        const nameById = new Map(people.map((p) => [p.id, p.name]));
        const eligibleIds =
          doctorIds.size > 0
            ? memberRows.filter((m) => doctorIds.has(m.user_id)).map((m) => m.user_id)
            : memberRows.map((m) => m.user_id);
        const ids = eligibleIds.length > 0 ? eligibleIds : [ctx.userId];
        return ids.map((id) => ({
          id,
          name: nameById.get(id) ?? (id === ctx.userId ? 'You' : 'Doctor'),
        }));
      });

      return c.json({ ok: true, doctors });
    });

    r.get('/formulary/upload/sample', requireRole('owner', 'doctor'), (c) => {
      const format = (c.req.query('format') ?? 'csv').toLowerCase();
      if (format === 'xlsx') {
        const bytes = makeSampleXlsx();
        return new Response(new Uint8Array(bytes), {
          status: 200,
          headers: {
            'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'Content-Disposition': 'attachment; filename="soma-medicines-sample.xlsx"',
            'Cache-Control': 'no-store',
          },
        });
      }
      return new Response(SAMPLE_CSV, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="soma-medicines-sample.csv"',
          'Cache-Control': 'no-store',
        },
      });
    });

    r.post('/formulary/upload/preview', requireRole('owner', 'doctor'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const contentLength = Number(c.req.header('content-length') ?? '0');
      if (contentLength > MAX_UPLOAD_BYTES + UPLOAD_FORM_OVERHEAD_BYTES) {
        return c.json(
          { error: 'file_too_large', problems: ['The file must be 1 MB or smaller.'] },
          413,
        );
      }

      const form = await c.req.formData().catch(() => null);
      const file = form?.get('file');
      if (!file || typeof file === 'string') {
        return c.json({ error: 'invalid_file', problems: ['Choose a .csv or .xlsx file.'] }, 400);
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        return c.json(
          { error: 'file_too_large', problems: ['The file must be 1 MB or smaller.'] },
          413,
        );
      }

      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsed = await parseMedicineUpload(bytes, file.name);
      if (!parsed.ok) {
        const status =
          parsed.error === 'file_too_large'
            ? 413
            : parsed.error === 'file_type_not_allowed'
              ? 415
              : 400;
        return c.json({ error: parsed.error, problems: parsed.problems }, status);
      }

      // Dry-run classification: writes nothing to the database.
      const work = clinicTx(c, async (tx): Promise<UploadPreviewRow[]> => {
        const uniqueKeys = [
          ...new Set(parsed.rows.map((row) => row.brand_key).filter((k) => k !== '')),
        ];

        const exactByKey = new Map<string, ExactDrugRow>();
        if (uniqueKeys.length > 0) {
          const exactRows = await tx.execute<ExactDrugRow>(sql`
            SELECT id,
                   clinic_id,
                   brand_name,
                   generic_salt,
                   strength,
                   dosage_form,
                   schedule,
                   brand_key,
                   listed,
                   source,
                   ingredients,
                   app.drug_unchecked(ingredients, source) AS unchecked
              FROM drugs_master
             WHERE brand_key IN (
               SELECT jsonb_array_elements_text(${JSON.stringify(uniqueKeys)}::text::jsonb)
             )
             ORDER BY (clinic_id IS NOT NULL) DESC, listed DESC, brand_name ASC, id ASC
          `);
          for (const row of exactRows) {
            if (!exactByKey.has(row.brand_key)) {
              exactByKey.set(row.brand_key, row);
            }
          }
        }

        const missingKeys = uniqueKeys.filter((k) => !exactByKey.has(k));
        const similarByKey = new Map<string, UploadCandidate[]>();
        if (missingKeys.length > MAX_NAMES_NOT_LISTED) {
          throw new UploadAbortError(400, 'too_many_not_listed');
        }
        for (let i = 0; i < missingKeys.length; i += SIMILAR_BATCH) {
          const batch = missingKeys.slice(i, i + SIMILAR_BATCH);
          const similarRows = await tx.execute<SimilarDrugRow>(sql`
            WITH inputs AS (
              SELECT x.key
                FROM jsonb_array_elements_text(${JSON.stringify(batch)}::text::jsonb) AS x(key)
            ),
            cand AS (
              SELECT i.key AS query_key,
                     c.drug_id,
                     c.sim,
                     c.exact,
                     c.phonetic,
                     row_number() OVER (
                       PARTITION BY i.key
                       ORDER BY c.exact DESC, c.sim DESC, c.phonetic DESC, c.drug_id ASC
                     ) AS rn
                FROM inputs i
                CROSS JOIN LATERAL app.drug_candidates(i.key, i.key) AS c
               WHERE c.exact OR c.phonetic OR c.sim >= 0.35
            )
            SELECT cand.query_key,
                   d.id,
                   d.clinic_id,
                   d.brand_name,
                   d.generic_salt,
                   d.strength,
                   d.dosage_form,
                   d.schedule
              FROM cand
              JOIN drugs_master d ON d.id = cand.drug_id
             WHERE cand.rn <= 5
             ORDER BY cand.query_key ASC, cand.rn ASC
          `);
          for (const row of similarRows) {
            const list = similarByKey.get(row.query_key) ?? [];
            list.push(toUploadCandidate(row));
            similarByKey.set(row.query_key, list);
          }
        }

        const firstLineByKey = new Map<string, number>();
        return parsed.rows.map((line) => {
          const duplicateOf = firstLineByKey.get(line.brand_key) ?? null;
          if (duplicateOf === null) firstLineByKey.set(line.brand_key, line.line);

          const exact = exactByKey.get(line.brand_key);
          if (exact && saltDiffers(line.salt, exact)) {
            // Same name, other contents: the person chooses.
            return {
              line: line.line,
              name: line.name,
              salt: line.salt,
              strength: line.strength,
              form: line.form,
              status: 'unclear',
              match: null,
              candidates: [toUploadCandidate(exact)],
              not_checked: false,
              duplicate_of_line: duplicateOf,
            };
          }
          if (exact) {
            return {
              line: line.line,
              name: line.name,
              salt: line.salt,
              strength: line.strength,
              form: line.form,
              status: 'found',
              match: toUploadCandidate(exact),
              candidates: [],
              not_checked: isRowNotChecked(exact),
              duplicate_of_line: duplicateOf,
            };
          }

          const candidates = similarByKey.get(line.brand_key) ?? [];
          if (candidates.length > 0) {
            // Similar names are NEVER auto-joined: the person must choose explicitly.
            return {
              line: line.line,
              name: line.name,
              salt: line.salt,
              strength: line.strength,
              form: line.form,
              status: 'unclear',
              match: null,
              candidates,
              not_checked: line.salt === null,
              duplicate_of_line: duplicateOf,
            };
          }

          return {
            line: line.line,
            name: line.name,
            salt: line.salt,
            strength: line.strength,
            form: line.form,
            status: 'new',
            match: null,
            candidates: [],
            not_checked: line.salt === null,
            duplicate_of_line: duplicateOf,
          };
        });
      });

      const rows = await work.catch((err: unknown) => {
        if (err instanceof UploadAbortError) return null;
        throw err;
      });
      if (!rows) {
        return c.json(
          {
            error: 'too_many_not_listed',
            problems: [
              `More than ${String(MAX_NAMES_NOT_LISTED)} names are not in the medicine list. Split the file and upload the parts one after another.`,
            ],
          },
          400,
        );
      }

      const summary = {
        total: rows.length,
        found: rows.filter((r) => r.status === 'found').length,
        new_count: rows.filter((r) => r.status === 'new').length,
        unclear: rows.filter((r) => r.status === 'unclear').length,
        not_checked: rows.filter((r) => r.not_checked).length,
        duplicates: rows.filter((r) => r.duplicate_of_line !== null).length,
      };

      return c.json({ ok: true, rows, summary });
    });

    r.post('/formulary/upload/confirm', requireRole('owner', 'doctor'), async (c) => {
      const ctx = c.get('clinic');
      if (!ctx) return c.json({ error: 'unauthenticated' }, 401);

      const body = UploadConfirmInputSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: 'invalid_body' }, 400);
      if (body.data.items.length > MAX_UPLOAD_ROWS) {
        return c.json({ error: 'too_many_rows' }, 400);
      }

      const doctorIds = [...new Set(body.data.doctor_ids)];

      try {
        const result = await clinicTx(c, async (tx) => {
          const memberRows = await tx.execute<{ user_id: string }>(sql`
            SELECT m.user_id
              FROM app.current_clinic_members() m
             WHERE m.role IN ('owner', 'doctor')
          `);
          const allowedDoctors = new Set(memberRows.map((m) => m.user_id));
          if (doctorIds.some((id) => !allowedDoctors.has(id))) {
            throw new UploadAbortError(400, 'invalid_doctor');
          }

          let addedCustom = 0;
          let addedFormulary = 0;
          let alreadyPresent = 0;
          let skipped = 0;
          let notCheckedCount = 0;
          const customIdByKey = new Map<string, string>();

          for (const item of body.data.items) {
            if (item.action === 'skip') {
              skipped++;
              continue;
            }

            let drugId: string;
            if (item.action === 'use_existing') {
              const [visible] = await tx.execute<{ id: string }>(sql`
                SELECT id FROM drugs_master WHERE id = ${item.drug_id}::uuid LIMIT 1
              `);
              if (!visible) {
                throw new UploadAbortError(400, 'drug_not_found');
              }
              drugId = visible.id;
            } else {
              const brandKey = normalizeBrandKey(item.name);
              if (!brandKey) {
                throw new UploadAbortError(400, 'invalid_body');
              }
              const seenId = customIdByKey.get(brandKey);
              if (seenId) {
                drugId = seenId;
              } else {
                const [existingOwn] = await tx.execute<{ id: string }>(sql`
                  SELECT id
                    FROM drugs_master
                   WHERE clinic_id = ${ctx.clinicId}::uuid
                     AND brand_key = ${brandKey}
                   LIMIT 1
                `);
                if (existingOwn) {
                  drugId = existingOwn.id;
                } else {
                  let parsedComp: ReturnType<typeof parseOptionalIngredients>;
                  try {
                    parsedComp = parseOptionalIngredients(item.salt, item.strength);
                  } catch {
                    throw new UploadAbortError(400, 'invalid_body');
                  }
                  try {
                    const created = await addCustomBrand(tx, {
                      brand_name: item.name,
                      ingredients: parsedComp.ingredients,
                      strength: parsedComp.strength,
                      dosage_form: item.form,
                      schedule: 'OTC',
                    });
                    drugId = created.id;
                    addedCustom++;
                    if (parsedComp.ingredients.length === 0) notCheckedCount++;
                  } catch (err) {
                    if (err instanceof CustomBrandError && err.reason === 'exists') {
                      const [raceRow] = await tx.execute<{ id: string }>(sql`
                        SELECT id
                          FROM drugs_master
                         WHERE clinic_id = ${ctx.clinicId}::uuid
                           AND brand_key = ${brandKey}
                         LIMIT 1
                      `);
                      if (!raceRow) throw err;
                      drugId = raceRow.id;
                    } else {
                      throw err;
                    }
                  }
                }
                customIdByKey.set(brandKey, drugId);
              }
            }

            for (const doctorId of doctorIds) {
              const [inserted] = await tx.execute<{ id: string }>(sql`
                INSERT INTO doctor_formulary (clinic_id, doctor_id, drug_id, use_count)
                VALUES (${ctx.clinicId}::uuid, ${doctorId}::uuid, ${drugId}::uuid, 0)
                ON CONFLICT (clinic_id, doctor_id, drug_id) DO NOTHING
                RETURNING id
              `);
              if (inserted) addedFormulary++;
              else alreadyPresent++;
            }
          }

          await tx.execute(sql`
            INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
            VALUES (
              ${ctx.clinicId}::uuid,
              ${ctx.userId}::uuid,
              'formulary.uploaded',
              'formulary_upload',
              NULL,
              ${JSON.stringify({
                added_custom: addedCustom,
                added_formulary: addedFormulary,
                already_present: alreadyPresent,
                skipped,
                not_checked_count: notCheckedCount,
                doctor_count: doctorIds.length,
                row_count: body.data.items.length,
              })}::text::jsonb
            )
          `);

          return {
            ok: true as const,
            added_custom: addedCustom,
            added_formulary: addedFormulary,
            already_present: alreadyPresent,
            skipped,
            not_checked_count: notCheckedCount,
            doctor_count: doctorIds.length,
          };
        });

        return c.json(result, 200);
      } catch (err) {
        if (err instanceof UploadAbortError) {
          return c.json({ error: err.code }, err.status);
        }
        throw err;
      }
    });
  });
}

export const api = createTemplatesFormularyApi();

// Port 1: events this dock consumes (empty for templates-formulary).
export const subscriptions: DockSubscriptions = {};
