import type { DockEnv } from '@clinic-os/dock-sdk/server';
import type { Context } from 'hono';
import { DB_WAIT_MS, withLimit } from './limits';

/**
 * Is the ambient scribe live for this clinic (control plane, T-021 gate)? The API answers through
 * the station's `scribeLive` port, on the control connection the request already has. Throws when
 * it can't tell; the caller must then refuse the audio (fail closed).
 */
export async function readScribeLive(c: Context<DockEnv>): Promise<boolean> {
  const scribeLive = c.get('scribeLive');
  if (!scribeLive) throw new Error('scribe gate: control plane not available');
  return withLimit(DB_WAIT_MS, () => scribeLive());
}
