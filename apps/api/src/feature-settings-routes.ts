// What a clinic can change about its features (T-072). The form and every check come from each
// dock's own definition (packages/dock-sdk/src/settings.ts). Any member reads; only an owner saves,
// here and in the database (patient 0021). Each changed value gets its own audit row.
import type { Tx } from '@clinic-os/db/client';
import { auditLogs, dockSettings } from '@clinic-os/db/schema';
import {
  describeSettings,
  resolveSettings,
  settingAccess,
  settingAddress,
  SHARED_SETTINGS,
  type SettingField,
  type StoredSetting,
} from '@clinic-os/dock-sdk';
import type { DockServerModule } from '@clinic-os/dock-sdk/server';
import { assertClinicRole } from '@clinic-os/station/auth';
import { eq, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  CLINICAL_ROLES,
  fail,
  handleError,
  needDbs,
  type SettingsRouteVariables,
} from './settings-routes';

export interface FeatureSettingField extends SettingField {
  /** The dock to name when saving it. */
  dock_id: string;
  value: unknown;
}

export interface FeatureSettingGroup {
  id: string;
  name: string;
  fields: FeatureSettingField[];
}

const SaveSchema = z.strictObject({
  changes: z
    .array(z.strictObject({ dock_id: z.string(), key: z.string(), value: z.unknown() }))
    .min(1)
    .max(50),
});

/** A change that cannot be saved. Nothing in the request is saved then. */
class SettingRefused extends Error {
  constructor(
    readonly status: 400 | 403,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const readStored = (tx: Tx, clinicId: string): Promise<StoredSetting[]> =>
  tx
    .select({ dock_id: dockSettings.dock_id, key: dockSettings.key, value: dockSettings.value })
    .from(dockSettings)
    .where(eq(dockSettings.clinic_id, clinicId));

async function enabledDocks(
  tx: Tx,
  clinicId: string,
  docks: readonly DockServerModule[],
): Promise<DockServerModule[]> {
  const rows = await tx.execute<{ dock_id: string }>(sql`
    SELECT c.dock_id
      FROM unnest(ARRAY[${sql.join(
        docks.map((d) => sql`${d.manifest.id}`),
        sql`, `,
      )}]::text[]) AS c (dock_id)
     WHERE app.has_dock(${clinicId}::uuid, c.dock_id)`);
  const on = new Set(rows.map((r) => r.dock_id));
  return docks.filter((d) => on.has(d.manifest.id));
}

function groupsOf(docks: readonly DockServerModule[], stored: readonly StoredSetting[]) {
  const shared: FeatureSettingGroup = { id: SHARED_SETTINGS, name: 'Whole clinic', fields: [] };
  const sharedNames = new Set<string>();
  const own: FeatureSettingGroup[] = [];
  for (const { manifest, settings } of docks) {
    const values: Record<string, unknown> = resolveSettings(manifest.id, settings, stored);
    const group: FeatureSettingGroup = { id: manifest.id, name: manifest.name, fields: [] };
    for (const { shared: name, ...field } of describeSettings(settings)) {
      if (name && sharedNames.has(name)) continue;
      if (name) sharedNames.add(name);
      (name ? shared : group).fields.push({
        ...field,
        dock_id: manifest.id,
        value: values[field.key],
      });
    }
    if (group.fields.length > 0) own.push(group);
  }
  return shared.fields.length > 0 ? [shared, ...own] : own;
}

/** What is wrong with a value, in words the owner can act on. */
function problemWith(
  field: SettingField | undefined,
  label: string,
  issue: z.core.$ZodIssue | undefined,
) {
  if (field?.kind === 'number') {
    return `${label}: enter a whole number from ${field.min ?? 0} to ${field.max ?? 'any'}`;
  }
  if (field?.kind === 'list') {
    return `${label}: enter 1 to ${field.max ?? 20} short names, separated by commas`;
  }
  return `${label}: ${issue?.message ?? 'not a valid value'}`;
}

const auditText = (value: unknown): string =>
  (Array.isArray(value) ? value.join(', ') : String(value)).slice(0, 300);

export function registerFeatureSettingsRoutes<E extends { Variables: SettingsRouteVariables }>(
  app: Hono<E>,
  docks: readonly DockServerModule[],
): void {
  const r = app as unknown as Hono<{ Variables: SettingsRouteVariables }>;

  r.get('/api/settings/features', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, [...CLINICAL_ROLES]);
      const groups = await needDbs(c).clinicDb.withClinic(ctx, async (tx) =>
        groupsOf(await enabledDocks(tx, ctx.clinicId, docks), await readStored(tx, ctx.clinicId)),
      );
      return c.json({ ok: true, can_edit: ctx.role === 'owner', groups });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.put('/api/settings/features', async (c) => {
    try {
      const ctx = assertClinicRole(c.get('session') ?? null, ['owner']);
      const { changes } = SaveSchema.parse(await c.req.json().catch(() => ({})));

      const groups = await needDbs(c).clinicDb.withClinic(ctx, async (tx) => {
        const on = await enabledDocks(tx, ctx.clinicId, docks);
        const checked = changes.map(({ dock_id, key, value }) => {
          const dock = on.find((d) => d.manifest.id === dock_id);
          if (!dock) {
            throw new SettingRefused(403, 'DOCK_NOT_ENABLED', 'This feature is not on');
          }
          const access = settingAccess(dock.settings, key);
          if (access.kind !== 'editable') {
            throw access.kind === 'locked'
              ? new SettingRefused(403, 'SETTING_LOCKED', 'This setting cannot be changed')
              : new SettingRefused(400, 'SETTING_UNKNOWN', 'There is no such setting');
          }
          const parsed = access.field.safeParse(value);
          // An absent value would silently become the default.
          if (value === undefined || !parsed.success) {
            const field = describeSettings(dock.settings).find((f) => f.key === key);
            throw new SettingRefused(
              400,
              'VALIDATION_ERROR',
              problemWith(field, access.info.label, parsed.error?.issues[0]),
            );
          }
          return { dock, key, value: parsed.data, at: settingAddress(dock_id, key, access.info) };
        });

        // One save at a time per clinic, so each audit row's old value is what it replaced.
        await tx.execute(sql`
          SELECT pg_advisory_xact_lock(hashtextextended(${`dock-settings:${ctx.clinicId}`}, 0))`);
        let stored = await readStored(tx, ctx.clinicId);
        for (const { dock, key, value, at } of checked) {
          const current: Record<string, unknown> = resolveSettings(
            dock.manifest.id,
            dock.settings,
            stored,
          );
          const old = current[key];
          if (JSON.stringify(old) === JSON.stringify(value)) continue;
          await tx.execute(sql`
            INSERT INTO dock_settings (clinic_id, dock_id, key, value, updated_by)
            VALUES (${ctx.clinicId}::uuid, ${at.dock_id}, ${at.key},
                    ${JSON.stringify(value)}::text::jsonb, ${ctx.userId}::uuid)
            ON CONFLICT (clinic_id, dock_id, key) DO UPDATE
              SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`);
          await tx.insert(auditLogs).values({
            clinic_id: ctx.clinicId,
            actor_user_id: ctx.userId,
            action: 'clinic.feature_setting_changed',
            entity_type: 'clinic',
            entity_id: ctx.clinicId,
            metadata: {
              feature: at.dock_id === SHARED_SETTINGS ? 'clinic' : at.dock_id,
              setting: at.key,
              old: auditText(old),
              new: auditText(value),
            },
          });
          stored = [
            ...stored.filter((s) => s.dock_id !== at.dock_id || s.key !== at.key),
            { ...at, value },
          ];
        }
        return groupsOf(on, stored);
      });
      return c.json({ ok: true, can_edit: true, groups });
    } catch (err) {
      if (err instanceof SettingRefused) return fail(c, err.status, err.code, err.message);
      return handleError(c, err);
    }
  });
}
