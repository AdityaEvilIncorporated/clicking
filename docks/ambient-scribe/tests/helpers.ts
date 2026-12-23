import {
  createDockRouter,
  createStaticEntitlements,
  type DockEnv,
} from '@clinic-os/dock-sdk/server';
import { createMemoryStorage, type ObjectStorage } from '@clinic-os/station/storage';
import { Hono } from 'hono';
import { createAmbientScribeApi, type AmbientScribeDeps } from '../api';
import type { ScribeExtractor } from '../api/extraction';
import { createStubExtractor } from '../api/extraction';
import { createMemoryScribeStore, type MemoryScribeStore } from '../api/repo';

export const CLINIC_A = '00000000-0000-4000-8000-0000000000a1';
export const CLINIC_B = '00000000-0000-4000-8000-0000000000b1';
export const USER_A = '00000000-0000-4000-8000-00000000a0a1';
export const USER_B = '00000000-0000-4000-8000-00000000b0b1';
export const ENC_A = '00000000-0000-4000-8000-0000000e0a01';
export const ENC_B = '00000000-0000-4000-8000-0000000e0b01';
export const SESSION = '00000000-0000-4000-8000-00000005e551';

/** A fake "WebM" chunk: synthetic bytes with a marker so leaks into logs are detectable. */
export function chunk(seq: number, marker = 'SYNTHAUDIO'): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`\x1aE\xdf\xa3${marker}-${seq}-`.padEnd(200, 'x'));
}

export interface Harness {
  app: Hono<DockEnv>;
  storage: ObjectStorage;
  store: MemoryScribeStore;
  clock: { t: number };
  as(clinic: 'a' | 'b' | null): Harness;
  enabled: string[];
}

export function harness(
  opts: { extractor?: ScribeExtractor; enabled?: string[]; storage?: ObjectStorage | null } = {},
): Harness {
  const clock = { t: Date.UTC(2026, 11, 21, 4, 30) };
  const store = createMemoryScribeStore({ now: () => clock.t });
  store.encounters.add(`${CLINIC_A}/${ENC_A}`);
  store.encounters.add(`${CLINIC_B}/${ENC_B}`);
  const storage = opts.storage === null ? null : (opts.storage ?? createMemoryStorage());
  const enabled = opts.enabled ?? ['ambient-scribe'];
  const deps: AmbientScribeDeps = {
    storage: () => {
      if (!storage) throw new Error('GCP_SA_KEY_JSON and GCS_BUCKET must be set');
      return storage;
    },
    repo: (c) => {
      const ctx = c.get('clinic');
      if (!ctx) throw new Error('no clinic');
      return store.forRequest(ctx);
    },
    extractor: () => opts.extractor ?? createStubExtractor({ AI_MODE: 'mock' }),
    now: () => clock.t,
  };
  const api = createAmbientScribeApi(deps);
  const build = (who: 'a' | 'b' | null): Harness => {
    const app = new Hono<DockEnv>();
    app.use('*', async (c, next) => {
      if (who === 'a') c.set('clinic', { clinicId: CLINIC_A, userId: USER_A });
      if (who === 'b') c.set('clinic', { clinicId: CLINIC_B, userId: USER_B });
      await next();
    });
    app.route(
      '/api/d/ambient-scribe',
      createDockRouter(api, createStaticEntitlements({ enabled })),
    );
    return { app, storage: storage as ObjectStorage, store, clock, as: build, enabled };
  };
  return build('a');
}

export function putChunk(
  h: Harness,
  seq: number,
  opts: { session?: string; enc?: string; body?: Uint8Array; type?: string } = {},
) {
  return h.app.request(`/api/d/ambient-scribe/encounters/${opts.enc ?? ENC_A}/chunks`, {
    method: 'POST',
    headers: {
      'content-type': opts.type ?? 'audio/webm;codecs=opus',
      'x-scribe-session': opts.session ?? SESSION,
      'x-scribe-seq': String(seq),
    },
    body: new Uint8Array(opts.body ?? chunk(seq)),
  });
}

export function finish(h: Harness, seqs: number[], opts: { session?: string; enc?: string } = {}) {
  return h.app.request(`/api/d/ambient-scribe/encounters/${opts.enc ?? ENC_A}/finish`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: opts.session ?? SESSION, seqs }),
  });
}

export function discard(h: Harness, opts: { session?: string; enc?: string } = {}) {
  return h.app.request(
    `/api/d/ambient-scribe/encounters/${opts.enc ?? ENC_A}/sessions/${opts.session ?? SESSION}`,
    {
      method: 'DELETE',
    },
  );
}
