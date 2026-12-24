import { z } from 'zod';
import type { DockSettingsSchema } from './manifest';

/*
 * What a clinic can change about a dock (port 6, T-072). The dock's own definition decides:
 *   setting(schema, { label })   the owner can change it, and the settings page shows it
 *   lockedSetting(schema)        nobody can: a stored value is ignored and the API refuses one
 *   a plain field                not offered yet: always its default, and the API refuses it
 */

export interface SettingInfo {
  /** The words above the field on the settings page. */
  label: string;
  help?: string;
  /**
   * One value for the whole clinic, saved once under this name. Every dock whose field has the
   * same name reads it, so a token looks the same at the front desk and on the TV.
   */
  shared?: string;
  /** Shown, and to be accepted, before the setting takes the value `on`. */
  warning?: { on: boolean; title: string; text: string; accept: string };
}

const editable = z.registry<SettingInfo>();
const locked = z.registry<{ locked: true }>();

/** Marks a dock setting as one the clinic's owner can change. */
export function setting<S extends z.ZodType>(schema: S, info: SettingInfo): S {
  editable.add(schema, info);
  return schema;
}

/** Marks a dock setting that no clinic may change (consent and privacy). */
export function lockedSetting<S extends z.ZodType>(schema: S): S {
  locked.add(schema, { locked: true });
  return schema;
}

/** Where shared settings are stored. Never a dock id: those start with a letter. */
export const SHARED_SETTINGS = '_clinic';

/** Token letters, the same on every screen. Q is taken by self check-in numbers (`Q-n`). */
export const tokenPrefixSetting = () =>
  setting(
    z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{1,3}$/, 'Use one to three letters')
      .refine((v) => v !== 'Q', 'Q is used for self check-in numbers')
      .default('A'),
    { label: 'Letters before a token number', shared: 'token_prefix' },
  );

export const consultationFeeSetting = () =>
  setting(z.number().int().min(0).max(50000).default(500), {
    label: 'Consultation fee, ₹',
    help: 'Filled in for a new visit. Staff can change it.',
    shared: 'consultation_fee_inr',
  });

/** One saved value, as the database returns it. */
export interface StoredSetting {
  [column: string]: unknown;
  dock_id: string;
  key: string;
  value: unknown;
}

/** Where a setting's value is stored. */
export function settingAddress(dockId: string, key: string, info?: SettingInfo) {
  return info?.shared ? { dock_id: SHARED_SETTINGS, key: info.shared } : { dock_id: dockId, key };
}

export type SettingAccess =
  { kind: 'editable'; info: SettingInfo; field: z.ZodType } | { kind: 'locked' | 'unknown' };

export function settingAccess(schema: DockSettingsSchema, key: string): SettingAccess {
  if (!Object.hasOwn(schema.shape, key)) return { kind: 'unknown' };
  const field = schema.shape[key] as z.ZodType;
  if (locked.has(field)) return { kind: 'locked' };
  const info = editable.get(field);
  return info ? { kind: 'editable', info, field } : { kind: 'unknown' };
}

/**
 * A dock's settings for one clinic: its saved values over the defaults. Each value is checked by
 * itself, so one that is out of date or no longer in the definition never affects the others.
 */
export function resolveSettings<S extends DockSettingsSchema>(
  dockId: string,
  schema: S,
  stored: readonly StoredSetting[],
): z.infer<S> {
  const values: Record<string, unknown> = schema.parse({});
  for (const key of Object.keys(schema.shape)) {
    const access = settingAccess(schema, key);
    if (access.kind !== 'editable') continue;
    const at = settingAddress(dockId, key, access.info);
    const row = stored.find((r) => r.dock_id === at.dock_id && r.key === at.key);
    if (!row) continue;
    const parsed = access.field.safeParse(row.value);
    if (parsed.success) values[key] = parsed.data;
  }
  return values as z.infer<S>;
}

/** One editable setting, ready to be sent to the settings page. */
export interface SettingField {
  key: string;
  label: string;
  help?: string;
  warning?: SettingInfo['warning'];
  kind: 'switch' | 'number' | 'choice' | 'list' | 'text';
  options?: string[];
  min?: number;
  max?: number;
  maxLength?: number;
}

interface FieldJson {
  type?: string;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  maxItems?: number;
}

const KINDS: Record<string, SettingField['kind']> = {
  boolean: 'switch',
  integer: 'number',
  number: 'number',
  array: 'list',
};

/** The form for a dock's settings, built from its definition. Locked settings are not in it. */
export function describeSettings(schema: DockSettingsSchema): (SettingField & {
  shared: string | null;
})[] {
  return Object.keys(schema.shape).flatMap((key) => {
    const access = settingAccess(schema, key);
    if (access.kind !== 'editable') return [];
    const { label, help, warning, shared } = access.info;
    const json = z.toJSONSchema(access.field, { io: 'input', unrepresentable: 'any' }) as FieldJson;
    return [
      {
        key,
        label,
        shared: shared ?? null,
        kind: json.enum ? 'choice' : (KINDS[json.type ?? ''] ?? 'text'),
        ...(help ? { help } : {}),
        ...(warning ? { warning } : {}),
        ...(json.enum ? { options: json.enum.map(String) } : {}),
        ...(json.minimum !== undefined ? { min: json.minimum } : {}),
        ...((json.maximum ?? json.maxItems) !== undefined
          ? { max: json.maximum ?? json.maxItems }
          : {}),
        ...(json.maxLength !== undefined ? { maxLength: json.maxLength } : {}),
      } satisfies SettingField & { shared: string | null },
    ];
  });
}
