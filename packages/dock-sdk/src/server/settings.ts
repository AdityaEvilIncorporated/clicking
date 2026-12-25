import type { Tx } from '@clinic-os/db/client';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { DockSettingsSchema } from '../manifest';
import { resolveSettings, SHARED_SETTINGS, type StoredSetting } from '../settings';

/**
 * The clinic's own settings for a dock, read in the request's transaction (RLS: own clinic only).
 * Call it in every handler that uses a setting; never keep the result between requests.
 */
export async function clinicSettings<S extends DockSettingsSchema>(
  tx: Tx,
  clinicId: string,
  dockId: string,
  schema: S,
): Promise<z.infer<S>> {
  const stored = await tx.execute<StoredSetting>(sql`
    SELECT dock_id, key, value
      FROM dock_settings
     WHERE clinic_id = ${clinicId}::uuid
       AND dock_id IN (${dockId}, ${SHARED_SETTINGS})
  `);
  return resolveSettings(dockId, schema, stored);
}
