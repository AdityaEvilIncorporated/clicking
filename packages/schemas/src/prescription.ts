import { z } from 'zod';
import { TimestampSchema, UuidSchema } from './common';
import { ApprovableRxSchema, RxDraftSchema } from './rx';

/**
 * One change the doctor made between `ai_draft_rx` and the approved `structured_rx`.
 * Paths are JSON Pointers into the Rx, e.g. `/medications/0/dose`. Feeds the edit-rate metric.
 */
export const EditDiffEntrySchema = z
  .strictObject({
    op: z.enum(['add', 'remove', 'replace']),
    path: z
      .string()
      .regex(/^(\/[^/]+)+$/, 'path must be a JSON Pointer such as /medications/0/dose'),
    before: z.unknown().optional(),
    after: z.unknown().optional(),
  })
  .refine((e) => e.op !== 'add' || (e.after !== undefined && e.before === undefined), {
    message: 'add has only `after`',
  })
  .refine((e) => e.op !== 'remove' || (e.before !== undefined && e.after === undefined), {
    message: 'remove has only `before`',
  })
  .refine((e) => e.op !== 'replace' || (e.before !== undefined && e.after !== undefined), {
    message: 'replace has `before` and `after`',
  });
export const EditDiffSchema = z.array(EditDiffEntrySchema);
export type EditDiff = z.infer<typeof EditDiffSchema>;

export const PrescriptionStatusSchema = z.enum(['draft', 'approved']);

/**
 * A prescription version. Approved versions are immutable; changes create version + 1.
 * `structured_rx` is the doctor's working copy; once approved it must pass ApprovableRxSchema.
 * `ai_draft_rx` is null when the doctor wrote the Rx without the scribe.
 */
export const PrescriptionSchema = z
  .strictObject({
    id: UuidSchema,
    clinic_id: UuidSchema,
    encounter_id: UuidSchema,
    version: z.number().int().positive(),
    status: PrescriptionStatusSchema,
    structured_rx: RxDraftSchema,
    ai_draft_rx: RxDraftSchema.nullable(),
    edit_diff: EditDiffSchema.nullable(),
    approved_at: TimestampSchema.nullable(),
    approved_by: UuidSchema.nullable(),
    created_at: TimestampSchema,
  })
  .superRefine((p, ctx) => {
    if (p.status === 'approved') {
      if (p.approved_at === null)
        ctx.addIssue({
          code: 'custom',
          message: 'approved needs approved_at',
          path: ['approved_at'],
        });
      if (p.approved_by === null)
        ctx.addIssue({
          code: 'custom',
          message: 'approved needs approved_by',
          path: ['approved_by'],
        });
      const check = ApprovableRxSchema.safeParse(p.structured_rx);
      if (!check.success) {
        for (const issue of check.error.issues) {
          ctx.addIssue({
            code: 'custom',
            message: issue.message,
            path: ['structured_rx', ...issue.path],
          });
        }
      }
    } else if (p.approved_at !== null || p.approved_by !== null) {
      ctx.addIssue({
        code: 'custom',
        message: 'a draft has no approval fields',
        path: ['approved_at'],
      });
    }
  });
export type Prescription = z.infer<typeof PrescriptionSchema>;
