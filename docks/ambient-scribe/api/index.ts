import {
  checkMeter,
  defineDockApi,
  requireRole,
  type DockEnv,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import { createScribeProvider, type AiEnv } from '@clinic-os/station/ai';
import {
  createGcsStorageFromEnv,
  type GcsEnv,
  type ObjectStorage,
} from '@clinic-os/station/storage';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import { manifest } from '../manifest';
import { decodeBundle, encodeBundle, upsertFrame, type AudioFrame } from './bundle';
import {
  CHUNK_MIME_TYPE,
  createScribeExtractor,
  ExtractionUnavailableError,
  type ScribeExtractor,
} from './extraction';
import { readScribeLive } from './gate';
import {
  aliveMarkerKey,
  bundleKey,
  finishedMarkerKey,
  isUuid,
  parseAudioKey,
  sessionPrefix,
} from './keys';
import { createSqlRepo, type ExtractionState, type ScribeRepo, type WipeReason } from './repo';
import { deleteSessionAudio } from './wipe';

/*
 * Mounted at /api/d/ambient-scribe/* behind requireDock() by the station (port 3).
 *
 *   POST   /encounters/:id/chunks              one ~10 s WebM/Opus chunk (raw body)
 *            headers X-Scribe-Session (uuid, from the browser), X-Scribe-Seq (0-9999)
 *   POST   /encounters/:id/finish              { sessionId, seqs } → extraction, then wipe
 *   POST   /encounters/:id/sessions/:sessionId/keepalive  the browser still has it open (60 s)
 *   DELETE /encounters/:id/sessions/:sessionId  Discard: wipe now
 *
 * Chunks, Finish and keepalive pass the voice gate first (T-065): role owner or doctor, the
 * encounter is this clinic's, the patient's latest ambient_recording consent is granted, and the
 * clinic's scribe gate is on. A refusal is 403 with a code, stores nothing, and wipes whatever the
 * session already held. Discard stays open to every role, because it only deletes.
 *
 * Audio is PHI (AGENTS A1.3): it is never logged, error bodies carry codes only, and it is gone
 * at most 5 minutes after Finish (see wipe.ts for the three layers).
 */

export const MAX_CHUNK_BYTES = 256 * 1024;
export const MAX_SEQ = 9999;
/** Sessions longer than this stop accepting audio (bundle stays under Vertex's inline limit). */
export const MAX_SESSION_MS = 60 * 60_000;
/**
 * Keepalives stop extending a session's life after this (matches the SQL due rule): an open
 * session's audio can't outlive its start by more than this + the sweeper's 5 minutes.
 */
export const MAX_OPEN_MS = 90 * 60_000;

/** Worker bindings this dock reads (names as in .env.example). */
export interface AmbientScribeEnv extends GcsEnv {
  AI_MODE?: string;
}

export interface AmbientScribeDeps {
  storage: (c: Context<DockEnv>) => ObjectStorage;
  repo: (c: Context<DockEnv>) => ScribeRepo;
  extractor: (c: Context<DockEnv>, repo?: ScribeRepo) => ScribeExtractor;
  /** Is the clinic's scribe gate on? Throws when it can't be read (the audio is then refused). */
  scribeLive: (c: Context<DockEnv>) => Promise<boolean>;
  now: () => number;
}

const envOf = (c: Context<DockEnv>): AmbientScribeEnv =>
  ((c as unknown as { env?: AmbientScribeEnv }).env ?? {}) as AmbientScribeEnv;

export const defaultDeps: AmbientScribeDeps = {
  storage: (c) => {
    const stationStorage = c.get('storage');
    if (stationStorage !== undefined) {
      if (!stationStorage) throw new Error('storage_unavailable');
      return stationStorage;
    }
    return createGcsStorageFromEnv(envOf(c));
  },
  repo: (c) => createSqlRepo(c),
  extractor: (c, repo) =>
    createScribeExtractor({
      resolveProvider: async () => {
        const resolver = c.get('resolveAiProvider');
        return resolver ? await resolver() : createScribeProvider(envOf(c) as AiEnv);
      },
      repo: repo ?? createSqlRepo(c),
    }),
  scribeLive: readScribeLive,
  now: () => Date.now(),
};

const FinishBody = z.strictObject({
  sessionId: z.string().refine(isUuid),
  seqs: z.array(z.number().int().min(0).max(MAX_SEQ)).max(MAX_SEQ + 1),
});

type ErrorCode =
  | 'invalid_request'
  | 'unsupported_media_type'
  | 'chunk_too_large'
  | 'encounter_not_found'
  | 'consent_required'
  | 'scribe_not_live'
  | 'gate_unavailable'
  | 'session_not_found'
  | 'session_closed'
  | 'session_too_long'
  | 'missing_chunks'
  | 'storage_unavailable'
  | 'extraction_unavailable'
  | 'extraction_failed';

const fail = (
  c: Context<DockEnv>,
  status: 400 | 403 | 404 | 409 | 413 | 415 | 502 | 503,
  error: ErrorCode,
  extra: object = {},
) => c.json({ error, ...extra }, status);

function storageOr503(deps: AmbientScribeDeps, c: Context<DockEnv>): ObjectStorage | null {
  try {
    return deps.storage(c);
  } catch {
    return null;
  }
}

/** Roles that may send voice. */
const VOICE_ROLES = ['owner', 'doctor'] as const;

type SessionIdOf = (c: Context<DockEnv>) => string | undefined | Promise<string | undefined>;

const finishSessionId: SessionIdOf = async (c) => {
  const body = FinishBody.safeParse(await c.req.json().catch(() => null));
  return body.success ? body.data.sessionId : undefined;
};

/** 403 for a session the server may not keep: wipes what it holds first, and audits the wipe. */
async function refuseAndWipe(
  deps: AmbientScribeDeps,
  c: Context<DockEnv>,
  encounterId: string,
  sessionId: string,
  error: 'consent_required' | 'scribe_not_live',
) {
  const reason: WipeReason = error === 'consent_required' ? 'consent_withdrawn' : 'scribe_off';
  const clinicId = c.get('clinic')?.clinicId ?? '';
  const repo = deps.repo(c);
  let held = true;
  let wiped = false;
  try {
    const storage = deps.storage(c);
    held = await repo.withSession(sessionId, {}, async (s) => {
      if (!s.row || s.row.encounterId !== encounterId || s.row.wipedAt) return false;
      // Marker first, as for Discard: the sweeper finishes the job if the delete below fails.
      await storage.put(finishedMarkerKey(clinicId, sessionId, deps.now()), '', {
        contentType: 'text/plain',
      });
      await s.markDiscarded();
      return true;
    });
    if (held) wiped = await wipeNow(storage, repo, clinicId, sessionId, reason);
  } catch {
    // Still refused. The session gets no more contact, so the sweeper wipes it as idle.
  }
  return fail(c, 403, error, held ? { wiped } : {});
}

/** Builds the dock API. Tests and the e2e fake server pass memory deps. */
export function createAmbientScribeApi(deps: AmbientScribeDeps = defaultDeps) {
  return defineDockApi(manifest, (r) => {
    r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

    /** Runs before the meter and before the body is stored. Consent is read on every request. */
    const voiceGate = (sessionIdOf: SessionIdOf) =>
      createMiddleware<DockEnv>(async (c, next) => {
        const encounterId = c.req.param('id');
        const sessionId = await sessionIdOf(c);
        if (!isUuid(encounterId) || !isUuid(sessionId)) return fail(c, 400, 'invalid_request');
        const consent = await deps.repo(c).voiceConsent(encounterId);
        // The same answer for a missing encounter and another clinic's.
        if (!consent) return fail(c, 403, 'encounter_not_found');
        if (!consent.granted) {
          return refuseAndWipe(deps, c, encounterId, sessionId, 'consent_required');
        }
        let live: boolean;
        try {
          live = await deps.scribeLive(c);
        } catch {
          // Can't tell: refuse, but keep the session so the browser can retry.
          return fail(c, 503, 'gate_unavailable');
        }
        if (!live) return refuseAndWipe(deps, c, encounterId, sessionId, 'scribe_not_live');
        await next();
      });
    const voiceRole = requireRole(...VOICE_ROLES);
    const chunkGate = voiceGate((c) => c.req.header('x-scribe-session'));
    const finishGate = voiceGate(finishSessionId);
    const keepaliveGate = voiceGate((c) => c.req.param('sessionId'));

    const chunkMeter = checkMeter(manifest, 'audio_chunks');
    r.post('/encounters/:id/chunks', voiceRole, chunkGate, chunkMeter, async (c) => {
      const encounterId = c.req.param('id');
      const sessionId = c.req.header('x-scribe-session') ?? '';
      const seqRaw = c.req.header('x-scribe-seq') ?? '';
      const seq = /^\d{1,4}$/.test(seqRaw) ? Number(seqRaw) : -1;
      if (!isUuid(encounterId) || !isUuid(sessionId) || seq < 0 || seq > MAX_SEQ) {
        return fail(c, 400, 'invalid_request');
      }
      const type = (c.req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
      if (type !== CHUNK_MIME_TYPE) return fail(c, 415, 'unsupported_media_type');
      const declared = Number(c.req.header('content-length') ?? '0');
      if (declared > MAX_CHUNK_BYTES) return fail(c, 413, 'chunk_too_large');
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      if (bytes.byteLength === 0) return fail(c, 400, 'invalid_request');
      if (bytes.byteLength > MAX_CHUNK_BYTES) return fail(c, 413, 'chunk_too_large');

      const storage = storageOr503(deps, c);
      if (!storage) return fail(c, 503, 'storage_unavailable');
      const repo = deps.repo(c);
      const clinicId = c.get('clinic')?.clinicId ?? '';

      let oldKey: string | null = null;
      const outcome = await repo.withSession(sessionId, { create: { encounterId } }, async (s) => {
        const row = s.row;
        if (!row || row.encounterId !== encounterId) return 'not_found' as const;
        if (row.finishedAt || row.discardedAt || row.wipedAt) return 'closed' as const;
        if (deps.now() - row.startedAt.getTime() > MAX_SESSION_MS) return 'too_long' as const;
        let frames: AudioFrame[] = [];
        if (row.objectKey) {
          const current = await storage.get(row.objectKey);
          // Gone: the sweeper wiped it (its DB audit may still be pending). Never start a new
          // bundle with the earlier audio missing; the browser falls back instead.
          if (!current) return 'closed' as const;
          frames = decodeBundle(current.body);
        }
        frames = upsertFrame(frames, { seq, bytes });
        // Again under the lock, right before storing: this upload may have waited for others.
        if (!(await s.voiceConsent())?.granted) return 'no_consent' as const;
        const key = bundleKey(clinicId, sessionId, deps.now());
        const body = encodeBundle(frames);
        await storage.put(key, body, { contentType: 'application/octet-stream' });
        await s.saveChunk({
          seq,
          bytes: bytes.byteLength,
          objectKey: key,
          totalBytes: body.byteLength,
        });
        oldKey = row.objectKey && row.objectKey !== key ? row.objectKey : null;
        return 'ok' as const;
      });
      if (outcome === 'not_found') return fail(c, 404, 'session_not_found');
      if (outcome === 'closed') return fail(c, 409, 'session_closed');
      if (outcome === 'too_long') return fail(c, 409, 'session_too_long');
      if (outcome === 'no_consent') {
        return refuseAndWipe(deps, c, encounterId, sessionId, 'consent_required');
      }
      // After commit; if this fails the old bundle dies with the session (wipe takes the folder).
      if (oldKey) await storage.delete(oldKey).catch(() => undefined);
      return c.json({ ok: true, seq }, 201);
    });

    const consultMeter = checkMeter(manifest, 'consults');
    r.post('/encounters/:id/finish', voiceRole, finishGate, consultMeter, async (c) => {
      const encounterId = c.req.param('id');
      const body = FinishBody.safeParse(await c.req.json().catch(() => null));
      if (!isUuid(encounterId) || !body.success) return fail(c, 400, 'invalid_request');
      const { sessionId, seqs } = body.data;
      const storage = storageOr503(deps, c);
      if (!storage) return fail(c, 503, 'storage_unavailable');
      const repo = deps.repo(c);
      const clinicId = c.get('clinic')?.clinicId ?? '';

      const locked = await repo.withSession(sessionId, {}, async (s) => {
        const row = s.row;
        if (!row || row.encounterId !== encounterId) return { kind: 'not_found' as const };
        if (row.finishedAt || row.discardedAt || row.wipedAt) return { kind: 'closed' as const };
        const have = new Set(await s.chunkSeqs());
        const missing = [...new Set(seqs)].filter((q) => !have.has(q)).sort((a, b) => a - b);
        if (missing.length > 0) return { kind: 'missing' as const, missing };
        // Last check before the audio goes to the AI.
        if (!(await s.voiceConsent())?.granted) return { kind: 'no_consent' as const };
        // Marker first: from here the sweeper deletes everything ≤ 5 min later, even if this
        // request dies before the immediate wipe below.
        await storage.put(finishedMarkerKey(clinicId, sessionId, deps.now()), '', {
          contentType: 'text/plain',
        });
        await s.markFinished();
        return { kind: 'ok' as const, objectKey: row.objectKey };
      });
      if (locked.kind === 'not_found') return fail(c, 404, 'session_not_found');
      if (locked.kind === 'closed') return fail(c, 409, 'session_closed');
      if (locked.kind === 'no_consent') {
        return refuseAndWipe(deps, c, encounterId, sessionId, 'consent_required');
      }
      if (locked.kind === 'missing')
        return fail(c, 409, 'missing_chunks', { missing: locked.missing });

      let status: ExtractionState;
      let draft: unknown = null;
      let errorCode: ErrorCode | null = null;
      let bundleBody: Uint8Array | null = null;
      let frames: AudioFrame[] = [];
      try {
        const bundle = locked.objectKey ? await storage.get(locked.objectKey) : null;
        bundleBody = bundle?.body ?? null;
        frames = bundle ? decodeBundle(bundle.body) : [];
        draft = await deps.extractor(c, repo).extract({
          clinicId,
          encounterId,
          sessionId,
          chunks: frames.map((f) => ({ seq: f.seq, bytes: f.bytes, mimeType: CHUNK_MIME_TYPE })),
        });
        status = 'done';
      } catch (err) {
        // Never log or return the error itself: provider errors can quote transcript text (L-039).
        status = err instanceof ExtractionUnavailableError ? 'unavailable' : 'failed';
        errorCode = status === 'unavailable' ? 'extraction_unavailable' : 'extraction_failed';
      } finally {
        bundleBody?.fill(0);
        for (const f of frames) f.bytes.fill(0);
      }

      const reason: WipeReason = status === 'done' ? 'extracted' : 'extraction_failed';
      const wiped = await wipeNow(storage, repo, clinicId, sessionId, reason, status);
      if (errorCode)
        return fail(c, errorCode === 'extraction_unavailable' ? 503 : 502, errorCode, { wiped });
      return c.json({ draft, wiped }, 200);
    });

    // Gated too: a paused recording sends no chunks, and its audio must go as soon as consent does.
    const keepalivePath = '/encounters/:id/sessions/:sessionId/keepalive';
    r.post(keepalivePath, voiceRole, keepaliveGate, async (c) => {
      const encounterId = c.req.param('id');
      const sessionId = c.req.param('sessionId');
      if (!isUuid(encounterId) || !isUuid(sessionId)) return fail(c, 400, 'invalid_request');
      const storage = storageOr503(deps, c);
      if (!storage) return fail(c, 503, 'storage_unavailable');
      const repo = deps.repo(c);
      const clinicId = c.get('clinic')?.clinicId ?? '';
      const outcome = await repo.withSession(sessionId, {}, async (s) => {
        const row = s.row;
        if (!row || row.encounterId !== encounterId) return 'not_found' as const;
        if (row.finishedAt || row.discardedAt || row.wipedAt) return 'closed' as const;
        if (deps.now() - row.startedAt.getTime() > MAX_OPEN_MS) return 'too_long' as const;
        const at = deps.now();
        // New marker first, then drop the older ones: there is always one for the sweeper to see.
        const fresh = aliveMarkerKey(clinicId, sessionId, at);
        await storage.put(fresh, '', { contentType: 'text/plain' });
        for (const k of await storage.list(sessionPrefix(clinicId, sessionId))) {
          if (k !== fresh && parseAudioKey(k)?.kind === 'alive') await storage.delete(k);
        }
        await s.touch();
        return 'ok' as const;
      });
      if (outcome === 'not_found') return fail(c, 404, 'session_not_found');
      if (outcome === 'closed') return fail(c, 409, 'session_closed');
      if (outcome === 'too_long') return fail(c, 409, 'session_too_long');
      return c.json({ ok: true }, 200);
    });

    r.delete('/encounters/:id/sessions/:sessionId', async (c) => {
      const encounterId = c.req.param('id');
      const sessionId = c.req.param('sessionId');
      if (!isUuid(encounterId) || !isUuid(sessionId)) return fail(c, 400, 'invalid_request');
      const storage = storageOr503(deps, c);
      if (!storage) return fail(c, 503, 'storage_unavailable');
      const repo = deps.repo(c);
      const clinicId = c.get('clinic')?.clinicId ?? '';
      const found = await repo.withSession(sessionId, {}, async (s) => {
        if (!s.row || s.row.encounterId !== encounterId) return false;
        if (!s.row.wipedAt) {
          await storage.put(finishedMarkerKey(clinicId, sessionId, deps.now()), '', {
            contentType: 'text/plain',
          });
          await s.markDiscarded();
        }
        return true;
      });
      // Unknown session: nothing was ever uploaded for it, so there is nothing to wipe.
      if (!found) return c.json({ wiped: true, objects: 0 }, 200);
      const wiped = await wipeNow(storage, repo, clinicId, sessionId, 'discarded');
      return c.json({ wiped }, 200);
    });
  });
}

/**
 * Immediate wipe + audit. Returns whether the audio is confirmed gone; if storage or the DB fails,
 * the Finish marker is still in place and the cron sweeper finishes the job within minutes.
 */
async function wipeNow(
  storage: ObjectStorage,
  repo: ScribeRepo,
  clinicId: string,
  sessionId: string,
  reason: WipeReason,
  extraction?: ExtractionState,
): Promise<boolean> {
  try {
    const { deleted, markers } = await deleteSessionAudio(storage, clinicId, sessionId, {
      keepMarkers: true,
    });
    await repo.recordWipe({
      sessionId,
      reason,
      objects: deleted,
      ...(extraction ? { extraction } : {}),
    });
    for (const m of markers) await storage.delete(m);
    return true;
  } catch {
    return false;
  }
}

export const api = createAmbientScribeApi();

// Port 1: events this dock consumes (each must be listed in manifest.events.consumes).
export const subscriptions: DockSubscriptions = {};

export {
  runSweep,
  deleteSessionAudio,
  FINISH_GRACE_MS,
  IDLE_MS,
  KEEPALIVE_MS,
  type SweepResult,
} from './wipe';
export { readVoiceConsent, type VoiceConsent } from './consent';
export { createSqlSweepAudit, createMemoryScribeStore, type SweepAudit } from './repo';
export type { ScribeExtractor, ScribeExtractionInput, ScribeAudioChunk } from './extraction';
export {
  createScribeExtractor,
  createStubExtractor,
  ExtractionUnavailableError,
} from './extraction';
