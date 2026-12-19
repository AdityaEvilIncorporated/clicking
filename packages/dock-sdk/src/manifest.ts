import { DockManifestSchema, type DockManifest } from '@clinic-os/schemas';
import { z } from 'zod';

/**
 * Validates a dock manifest when the dock module loads, so a broken manifest fails at boot (and in
 * `tools/manifest-lint`), never at request time. Use it in `docks/<id>/manifest.ts`:
 *
 *   export const manifest = defineManifest({ id: 'hello-dock', ... });
 */
export function defineManifest(manifest: DockManifest): DockManifest {
  const res = DockManifestSchema.safeParse(manifest);
  if (!res.success) {
    const where = typeof manifest.id === 'string' ? manifest.id : '<unknown dock>';
    throw new Error(`invalid dock manifest ${where}: ${z.prettifyError(res.error)}`);
  }
  return Object.freeze(res.data) as DockManifest;
}

/** A dock's settings: a Zod object whose every field has a default, so `parse({})` works. */
export type DockSettingsSchema = z.ZodObject<z.ZodRawShape>;

/**
 * Port 6: auto-rendered settings. Each dock exports a Zod object; the admin UI renders a form from
 * it and stores the values per clinic. Every field must have a default (a fresh clinic has no
 * stored settings), which this checks at load time.
 */
export function defineSettings<S extends DockSettingsSchema>(schema: S): S {
  const res = schema.safeParse({});
  if (!res.success) {
    throw new Error(
      `dock settings need a default for every field: ${z.prettifyError(res.error)}`,
    );
  }
  return schema;
}

/** Route paths a dock owns are namespaced under its id: `/<id>` or `/<id>/...`. */
export function routeBelongsToDock(dockId: string, path: string): boolean {
  return path === `/${dockId}` || path.startsWith(`/${dockId}/`);
}

/** The API mount point for a dock (port 3). */
export const dockApiBase = (dockId: string): string => `/api/d/${dockId}`;
