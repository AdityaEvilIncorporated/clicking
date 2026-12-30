import { z } from 'zod';
import {
  CapabilityNameSchema,
  DockIdSchema,
  NonEmptyStringSchema,
  TimestampSchema,
  UuidSchema,
} from './common';
import { EventTypeSchema } from './events';

const semver = z.string().regex(/^\d+\.\d+\.\d+$/, 'version must be semver x.y.z');
const routePath = z
  .string()
  .regex(/^\/[a-z0-9\-/:]*$/, 'route must start with / and be lower-case');
const meterKey = z.string().regex(/^[a-z][a-z0-9_]*$/, 'meter key must be lower_snake');

export const DockTierSchema = z.enum(['mvp', 'v1', 'v2', 'shell']);

/**
 * `docks/<id>/manifest.ts` exports one of these. Routes, sidebar items, slots and tables are
 * declared here, never hand-wired (AGENTS A1.1). Tables must be `dk_<dock_id_with_underscores>_*`.
 */
export const DockManifestSchema = z
  .strictObject({
    id: DockIdSchema,
    name: NonEmptyStringSchema,
    version: semver,
    tier: DockTierSchema,
    description: NonEmptyStringSchema,
    routes: z.array(z.strictObject({ path: routePath, title: NonEmptyStringSchema })),
    sidebar: z.array(
      z.strictObject({
        label: NonEmptyStringSchema,
        path: routePath,
        /** lucide-react icon name, e.g. "users" (AGENTS A2: bundled icons only). */
        icon: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'icon must be a lucide kebab-case name'),
      }),
    ),
    /** Named UI slots this dock fills, e.g. "consult.right-pane". */
    slots: z.array(
      z
        .string()
        .regex(/^[a-z]+(\.[a-z][a-z0-9-]*)+$/, 'slot must be dotted, e.g. consult.right-pane'),
    ),
    capabilities: z.strictObject({
      provides: z.array(CapabilityNameSchema),
      requires: z.array(CapabilityNameSchema),
    }),
    events: z.strictObject({
      emits: z.array(EventTypeSchema),
      consumes: z.array(EventTypeSchema),
    }),
    tables: z.array(z.string()),
    meters: z.array(
      z.strictObject({ key: meterKey, label: NonEmptyStringSchema, unit: NonEmptyStringSchema }),
    ),
  })
  .superRefine((m, ctx) => {
    const prefix = `dk_${m.id.replaceAll('-', '_')}_`;
    m.tables.forEach((t, i) => {
      if (!t.startsWith(prefix) || !/^[a-z0-9_]+$/.test(t) || t.length === prefix.length) {
        ctx.addIssue({
          code: 'custom',
          message: `table must be named ${prefix}<name>`,
          path: ['tables', i],
        });
      }
    });
    const routes = new Set(m.routes.map((r) => r.path));
    m.sidebar.forEach((s, i) => {
      if (!routes.has(s.path)) {
        ctx.addIssue({
          code: 'custom',
          message: 'sidebar item must point at one of the dock routes',
          path: ['sidebar', i, 'path'],
        });
      }
    });
  });
export type DockManifest = z.infer<typeof DockManifestSchema>;

/**
 * Resolved entitlement for one clinic and dock, as returned by packages/dock-sdk.
 * App code asks the SDK; it never branches on plan names.
 */
export const EntitlementSchema = z
  .strictObject({
    clinic_id: UuidSchema,
    dock_id: DockIdSchema,
    enabled: z.boolean(),
    source: z.enum(['plan', 'override', 'trial']),
    meters: z.array(
      z.strictObject({
        key: meterKey,
        period: z.literal('month'),
        /** null = unlimited. */
        limit: z.number().int().min(0).nullable(),
        used: z.number().int().min(0),
      }),
    ),
    expires_at: TimestampSchema.nullable(),
  })
  .refine((e) => e.source !== 'trial' || e.expires_at !== null, {
    message: 'a trial entitlement needs expires_at',
    path: ['expires_at'],
  });
export type Entitlement = z.infer<typeof EntitlementSchema>;

/**
 * Features that are no switch: no code asks for them and they are part of every prescription.
 * Automatic WhatsApp has its own switch (T-124).
 */
export const BUILT_IN_FEATURE_IDS: readonly string[] = [
  'safety-checks',
  'bilingual-rx',
  'whatsapp-delivery',
];

/**
 * Catalogued but not built (no page at all, or only a placeholder), so the server refuses to switch
 * them on or sell them.
 */
export const UNBUILT_FEATURE_IDS: readonly string[] = [
  'paper-rx-scan',
  'mini-pharmacy',
  'analytics',
  'abdm',
  'patient-portal',
  'teleconsult',
  'specialty-packs',
];

/** The switch that lets a clinic's owner add another clinic (T-184). It has no pages of its own. */
export const MULTIPLE_CLINICS = 'multi-location';
/** The switch that lets a clinic have more than one doctor (T-186). No pages of its own either. */
export const MULTIPLE_DOCTORS = 'multi-doctor';

export const isBuiltInFeature = (id: string) => BUILT_IN_FEATURE_IDS.includes(id);
export const isUnbuiltFeature = (id: string) => UNBUILT_FEATURE_IDS.includes(id);
/** Can be offered for a plan, a deal or a new clinic. */
export const isSwitchableFeature = (id: string) => !isBuiltInFeature(id) && !isUnbuiltFeature(id);

/** Why the server refuses this feature, in words, or null. */
export function featureRefusal(id: string): { code: string; message: string } | null {
  if (isBuiltInFeature(id)) {
    return {
      code: 'FEATURE_BUILT_IN',
      message: 'This is part of every prescription, so there is no switch for it.',
    };
  }
  if (isUnbuiltFeature(id)) {
    return {
      code: 'FEATURE_NOT_BUILT',
      message: 'This feature is not built yet, so it can’t be switched on or sold.',
    };
  }
  return null;
}
