import type { Tx } from '@clinic-os/db/client';
import type { DockManifest } from '@clinic-os/schemas';
import { sql } from 'drizzle-orm';
import type { Context } from 'hono';
import {
  createCapabilityRegistry,
  type CapabilityImpl,
  type CapabilityRegistry,
} from '../capability';
import type { DockApi, DockEnv } from './hono';

/** The registry of everything these docks' APIs provide (port 5). Built once, at boot. */
export function collectCapabilities(
  docks: readonly { manifest: DockManifest; api?: DockApi }[],
): CapabilityRegistry {
  const registry = createCapabilityRegistry(docks.map((d) => d.manifest));
  for (const { manifest, api } of docks) {
    for (const [name, impl] of Object.entries(api?.capabilities ?? {})) {
      registry.provide<string>(manifest.id, name, impl);
    }
  }
  return registry;
}

export interface EnabledProvider<N extends string> {
  dockId: string;
  impl: CapabilityImpl<N>;
}

/**
 * The providers of `names` that the clinic has on, in the order of `names`. It asks app.has_dock(),
 * as the providers' RLS does, in the transaction they will write in.
 */
export async function enabledProviders<N extends string>(
  c: Context<DockEnv>,
  tx: Tx,
  names: readonly N[],
): Promise<EnabledProvider<N>[]> {
  const ctx = c.get('clinic');
  const registry = c.get('capabilities');
  const dockIds = names.flatMap((name) => registry?.providerOf(name) ?? []);
  if (!ctx || !registry || dockIds.length === 0) return [];
  const rows = await tx.execute<{ dock_id: string }>(sql`
    SELECT d.dock_id
      FROM unnest(ARRAY[${sql.join(
        dockIds.map((id) => sql`${id}`),
        sql`, `,
      )}]::text[]) AS d (dock_id)
     WHERE app.has_dock(${ctx.clinicId}::uuid, d.dock_id)`);
  const enabled = new Set(rows.map((r) => r.dock_id));
  return names.flatMap((name) => {
    const dockId = registry.providerOf(name);
    const impl = registry.resolve(name, enabled);
    return dockId && impl ? [{ dockId, impl }] : [];
  });
}
