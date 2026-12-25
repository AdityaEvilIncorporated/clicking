import {
  createDockRouter,
  createStaticEntitlements,
  type DockEnv,
} from '@clinic-os/dock-sdk/server';
import type { Role } from '@clinic-os/schemas';
import { createMemoryStorage, type ObjectStorage } from '@clinic-os/station/storage';
import { Hono } from 'hono';
import { readFileSync } from 'node:fs';
import { createAmbientScribeApi, createRecordingKeys, type AmbientScribeDeps } from '../api';
import { decodeBundle, type AudioFrame } from '../api/bundle';
import type { ScribeExtractor } from '../api/extraction';
import { createStubExtractor } from '../api/extraction';
import { openBundle } from '../api/recording-keys';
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

/** A real recorded piece (one second of tone), for tests whose Finish joins the sound. */
export const realPiece = (seq: number): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(
    readFileSync(
      new URL(`../../../packages/scribe/test/fixtures/piece-${seq % 3}.webm`, import.meta.url),
    ),
  );

export interface Harness {
  app: Hono<DockEnv>;
  storage: ObjectStorage;
  store: MemoryScribeStore;
  clock: { t: number };
  /** The clinic's scribe gate: on, off, or unreadable (control plane down). */
  gate: { live: boolean | 'down' };
  /** Records the latest voice consent for an encounter's patient. */
  consent(granted: boolean, enc?: string): void;
  /** The same server, signed in to clinic A with another role. */
  role(role: Role): Harness;
  as(clinic: 'a' | 'b' | null): Harness;
  enabled: string[];
  /** The pieces in a stored bundle, opened with the key that only the API has. */
  frames(objectKey: string, session?: string): Promise<AudioFrame[]>;
  /** The API's process ends and a new one starts: its memory is gone, storage and rows stay. */
  restart(): void;
}

export function harness(
  opts: { extractor?: ScribeExtractor; enabled?: string[]; storage?: ObjectStorage | null } = {},
): Harness {
  const clock = { t: Date.UTC(2026, 11, 21, 4, 30) };
  const store = createMemoryScribeStore({ now: () => clock.t });
  store.encounters.add(`${CLINIC_A}/${ENC_A}`);
  store.encounters.add(`${CLINIC_B}/${ENC_B}`);
  const granted = { granted: true, noticeVersion: '2026-12-v1' };
  store.consents.set(`${CLINIC_A}/${ENC_A}`, granted);
  store.consents.set(`${CLINIC_B}/${ENC_B}`, granted);
  const gate: Harness['gate'] = { live: true };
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
    scribeLive: () =>
      gate.live === 'down'
        ? Promise.reject(new Error('control plane down'))
        : Promise.resolve(gate.live),
    now: () => clock.t,
  };
  let keys = createRecordingKeys();
  Object.defineProperty(deps, 'keys', { get: () => keys });
  const api = createAmbientScribeApi(deps);
  const build = (who: 'a' | 'b' | null, role: Role = 'doctor'): Harness => {
    const app = new Hono<DockEnv>();
    app.use('*', async (c, next) => {
      if (who === 'a') c.set('clinic', { clinicId: CLINIC_A, userId: USER_A });
      if (who === 'b') c.set('clinic', { clinicId: CLINIC_B, userId: USER_B });
      if (who) c.set('role', role);
      await next();
    });
    app.route(
      '/api/d/ambient-scribe',
      createDockRouter(api, createStaticEntitlements({ enabled })),
    );
    return {
      app,
      storage: storage as ObjectStorage,
      store,
      clock,
      gate,
      consent: (ok, enc = ENC_A) =>
        void store.consents.set(`${CLINIC_A}/${enc}`, { ...granted, granted: ok }),
      role: (r) => build('a', r),
      as: (w) => build(w),
      enabled,
      frames: async (objectKey, session = SESSION) => {
        const key = await keys.get(CLINIC_A, session);
        const stored = await storage?.get(objectKey);
        if (!key || !stored) throw new Error('no key or no bundle');
        return decodeBundle(await openBundle(key, objectKey, stored.body));
      },
      restart: () => void (keys = createRecordingKeys()),
    };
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
