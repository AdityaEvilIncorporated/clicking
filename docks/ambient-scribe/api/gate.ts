import { createDb, withClinic } from '@clinic-os/db/client';
import type { DockEnv } from '@clinic-os/dock-sdk/server';
import { getScribeMode } from '@clinic-os/scribe/db';
import type { Context } from 'hono';

/**
 * Is the ambient scribe live for this clinic (control plane, T-021 gate)? Same rule as the consult
 * screen: the switch is on AND the latest eval run still passes.
 *
 * The station gives docks no control-plane handle, so this opens its own short connection as
 * clinic_app. Throws when it can't tell; the caller must then refuse the audio (fail closed).
 */
export async function readScribeLive(c: Context<DockEnv>): Promise<boolean> {
  const url = (c.env as { CONTROL_DATABASE_URL?: string } | undefined)?.CONTROL_DATABASE_URL;
  const clinic = c.get('clinic');
  if (!url || !clinic) throw new Error('scribe gate: control plane not available');
  const handle = createDb(url, { max: 1 });
  try {
    const info = await withClinic(handle.db, clinic, (tx) => getScribeMode(tx, clinic.clinicId));
    return info.mode === 'ambient';
  } finally {
    await handle.sql.end({ timeout: 5 });
  }
}
