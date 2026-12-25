import type { DockEnv, DockGoogleScribe } from '@clinic-os/dock-sdk/server';
import { isGoogleRefusal, type GoogleRefusal } from '@clinic-os/scribe/google';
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

/** A clinic on paid Google (T-095). null = it doesn't use it. Throws when it can't be read. */
export async function readGoogleScribe(c: Context<DockEnv>): Promise<DockGoogleScribe | null> {
  const googleScribe = c.get('googleScribe');
  return googleScribe ? withLimit(DB_WAIT_MS, () => googleScribe()) : null;
}

/** An unknown code still refuses: it is shown as "the scribe is off". */
export const refusalCode = (code: string): GoogleRefusal | 'scribe_not_live' =>
  isGoogleRefusal(code) ? code : 'scribe_not_live';
