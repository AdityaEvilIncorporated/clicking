import {
  checkMeter,
  defineDockApi,
  requireRole,
  type DockEnv,
  type DockGoogleScribe,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import { isGoogleRefusal, type GoogleRefusal } from '@clinic-os/scribe/google';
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
import { readGoogleScribe, readScribeLive, refusalCode } from './gate';
import {
  aliveMarkerKey,
  bundleKey,
  finishedMarkerKey,
  isUuid,
  parseAudioKey,
  sessionPrefix,
} from './keys';
import {
  createSqlRepo,
  type ExtractionState,
  type ScribeRepo,
  type SessionRow,
  type SessionTx,
  type WipeReason,
} from './repo';
import { deleteSessionAudio } from './wipe';
import { BusyError, limitStorage } from './limits';
import {
  BUNDLE_CONTENT_TYPE,
  lockBundle,
  openBundle,
  recordingKeys,
  type RecordingKeys,
} from './recording-keys';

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
 * clinic's scribe gate is on; a clinic on paid Google (T-095) also needs everything that path asks
 * for. A refusal is 403 with a code, stores nothing, and wipes whatever the
 * session already held. Discard stays open to every role, because it only deletes.
 *
 * Storage is only called between database transactions, never inside one (T-112): with the Postgres
 * fallback both share the request's single connection. A wait that runs out is 504 `busy`; the
 * browser sends the same request again.
 *
 * Stored audio is locked with a key that only this process has (recording-keys.ts, T-136). After a
 * restart, a session with audio is lost: the next chunk, keepalive or Finish wipes it and answers
 * 409 `session_closed`, and the browser stops recording and offers dictation or typing.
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
  /** Paid Google for this clinic, or null. Throws when it can't be read (refused, as above). */
  googleScribe?: (c: Context<DockEnv>) => Promise<DockGoogleScribe | null>;
  now: () => number;
  /** Defaults to the API's own keys. Tests give a new set to act out a restart. */
  keys?: RecordingKeys;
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
  googleScribe: readGoogleScribe,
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
  | GoogleRefusal
  | 'gate_unavailable'
  | 'session_not_found'
  | 'session_closed'
  | 'session_too_long'
  | 'missing_chunks'
  | 'storage_unavailable'
  | 'extraction_unavailable'
  | 'extraction_failed'
  | 'busy';

const fail = (
  c: Context<DockEnv>,
  status: 400 | 403 | 404 | 409 | 413 | 415 | 502 | 503 | 504,
  error: ErrorCode,
  extra: object = {},
) => c.json({ error, ...extra }, status);

function storageOr503(deps: AmbientScribeDeps, c: Context<DockEnv>): ObjectStorage | null {
  try {
    return limitStorage(deps.storage(c));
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

/**
 * Marker, then the row, so the sweeper finishes the job if anything after the marker fails (Discard
 * and refusals). 'absent': no such session here. 'wiped': its audio was already deleted.
 */
async function closeSession(
  deps: AmbientScribeDeps,
  storage: ObjectStorage,
  repo: ScribeRepo,
  clinicId: string,
  encounterId: string,
  sessionId: string,
): Promise<'absent' | 'wiped' | 'closed'> {
  const stateOf = (s: SessionTx) => {
    if (!s.row || s.row.encounterId !== encounterId) return 'absent' as const;
    return s.row.wipedAt ? ('wiped' as const) : ('open' as const);
  };
  const before = await repo.withSession(sessionId, {}, (s) => Promise.resolve(stateOf(s)));
  if (before !== 'open') return before;
  const marker = finishedMarkerKey(clinicId, sessionId, deps.now());
  await storage.put(marker, '', { contentType: 'text/plain' });
  const after = await repo.withSession(sessionId, {}, async (s) => {
    const state = stateOf(s);
    if (state === 'open') await s.markDiscarded();
    return state;
  });
  if (after === 'open') return 'closed';
  // Another request wiped it meanwhile: no audio left for this marker to point at.
  await storage.delete(marker).catch(() => undefined);
  return after;
}

const REFUSALS = {
  consent_required: { status: 403, reason: 'consent_withdrawn' },
  scribe_not_live: { status: 403, reason: 'scribe_off' },
  /** The API restarted and the recording's key is gone. */
  session_closed: { status: 409, reason: 'orphan' },
} as const satisfies Partial<Record<ErrorCode, { status: 403 | 409; reason: WipeReason }>>;

/** For a session the server may not or can't go on with: wipes what it holds, and audits the wipe. */
async function refuseAndWipe(
  deps: AmbientScribeDeps,
  c: Context<DockEnv>,
  encounterId: string,
  sessionId: string,
  error: keyof typeof REFUSALS | GoogleRefusal,
) {
  // Paid Google saying no is the scribe being off, with its reason.
  const { status, reason } = REFUSALS[isGoogleRefusal(error) ? 'scribe_not_live' : error];
  const clinicId = c.get('clinic')?.clinicId ?? '';
  const repo = deps.repo(c);
  let held = true;
  let wiped = false;
  try {
    const storage = limitStorage(deps.storage(c));
    held = (await closeSession(deps, storage, repo, clinicId, encounterId, sessionId)) === 'closed';
    if (held) wiped = await wipeNow(deps, storage, repo, clinicId, sessionId, reason);
  } catch {
    // Still refused. The session gets no more contact, so the sweeper wipes it as idle.
  }
  return fail(c, status, error, held ? { wiped } : {});
}

/** Builds the dock API. Tests and the e2e fake server pass memory deps. */
export function createAmbientScribeApi(deps: AmbientScribeDeps = defaultDeps) {
  return defineDockApi(manifest, (r) => {
    r.onError((err, c) => {
      if (!(err instanceof BusyError)) throw err;
      c.header('retry-after', '2');
      return fail(c, 504, 'busy');
    });

    r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

    /** Runs before the meter and before the body is stored. Consent is read on every request. */
    const voiceGate = (sessionIdOf: SessionIdOf, mayStart = false) =>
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
        let google: DockGoogleScribe | null;
        try {
          google = (await deps.googleScribe?.(c)) ?? null;
          // On paid Google the reasons below say more than "off".
          live = google !== null || (await deps.scribeLive(c));
        } catch {
          // Can't tell: refuse, but keep the session so the browser can retry.
          return fail(c, 503, 'gate_unavailable');
        }
        if (!live) return refuseAndWipe(deps, c, encounterId, sessionId, 'scribe_not_live');
        if (google?.refusal) {
          return refuseAndWipe(deps, c, encounterId, sessionId, refusalCode(google.refusal));
        }
        // Little is left of the month's limit: a recording that is open may finish, none may start.
        if (mayStart && google?.startRefusal) {
          const open = await deps.repo(c).withSession(sessionId, {}, (s) => Promise.resolve(s.row));
          if (!open) return fail(c, 403, refusalCode(google.startRefusal));
        }
        await next();
      });
    const voiceRole = requireRole(...VOICE_ROLES);
    const chunkGate = voiceGate((c) => c.req.header('x-scribe-session'), true);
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

      const outcome = await storeChunk(deps, storage, repo, {
        clinicId,
        encounterId,
        sessionId,
        seq,
        bytes,
      });
      if (outcome === 'not_found') return fail(c, 404, 'session_not_found');
      if (outcome === 'closed') return fail(c, 409, 'session_closed');
      if (outcome === 'too_long') return fail(c, 409, 'session_too_long');
      if (outcome === 'lost') {
        return refuseAndWipe(deps, c, encounterId, sessionId, 'session_closed');
      }
      if (outcome === 'no_consent') {
        return refuseAndWipe(deps, c, encounterId, sessionId, 'consent_required');
      }
      return c.json({ ok: true, seq }, 201);
    });

    /**
     * The connection can drop while the model is thinking, and the browser then asks again. The
     * work was done once and the audio is gone, so give the same answer (T-122). Before the meter:
     * asking again is not another visit.
     */
    const answered = createMiddleware<DockEnv>(async (c, next) => {
      const encounterId = c.req.param('id') ?? '';
      const sessionId = await finishSessionId(c);
      if (!isUuid(encounterId) || !isUuid(sessionId)) return fail(c, 400, 'invalid_request');
      const repo = deps.repo(c);
      const row = await repo.withSession(sessionId, {}, (s) => Promise.resolve(s.row));
      if (row?.encounterId !== encounterId) return next();
      if (isLost(deps, row)) {
        return refuseAndWipe(deps, c, encounterId, sessionId, 'session_closed');
      }
      if (!row.finishedAt) return next();
      if (row.extraction === 'running' && !row.wipedAt) {
        if (keysOf(deps).knows(row.clinicId, sessionId)) throw new BusyError();
        // The API restarted while the model was reading. The draft was saved, or it never will be.
        const storage = storageOr503(deps, c);
        if (!storage) return fail(c, 503, 'storage_unavailable');
        const draft = await repo.savedDraft(encounterId, row.finishedAt);
        const wiped = await wipeNow(
          deps,
          storage,
          repo,
          row.clinicId,
          sessionId,
          draft ? 'extracted' : 'extraction_failed',
          draft ? 'done' : 'failed',
        );
        return draft ? c.json({ draft, wiped }, 200) : fail(c, 502, 'extraction_failed', { wiped });
      }
      const wiped = row.wipedAt !== null;
      if (row.extraction === 'done') {
        const draft = await repo.savedDraft(encounterId, row.finishedAt);
        return draft ? c.json({ draft, wiped }, 200) : fail(c, 409, 'session_closed');
      }
      return row.extraction === 'unavailable'
        ? fail(c, 503, 'extraction_unavailable', { wiped })
        : fail(c, 502, 'extraction_failed', { wiped });
    });

    const consultMeter = checkMeter(manifest, 'consults');
    r.post('/encounters/:id/finish', voiceRole, finishGate, answered, consultMeter, async (c) => {
      const encounterId = c.req.param('id');
      const body = FinishBody.safeParse(await c.req.json().catch(() => null));
      if (!isUuid(encounterId) || !body.success) return fail(c, 400, 'invalid_request');
      const { sessionId, seqs } = body.data;
      const storage = storageOr503(deps, c);
      if (!storage) return fail(c, 503, 'storage_unavailable');
      const repo = deps.repo(c);
      const clinicId = c.get('clinic')?.clinicId ?? '';

      /** Under the lock. Consent is the last check before the audio goes to the AI. */
      const ready = async (s: SessionTx) => {
        const row = s.row;
        if (!row || row.encounterId !== encounterId) return { kind: 'not_found' as const };
        if (row.finishedAt || row.discardedAt || row.wipedAt) return { kind: 'closed' as const };
        const have = new Set(await s.chunkSeqs());
        const missing = [...new Set(seqs)].filter((q) => !have.has(q)).sort((a, b) => a - b);
        if (missing.length > 0) return { kind: 'missing' as const, missing };
        if (!(await s.voiceConsent())?.granted) return { kind: 'no_consent' as const };
        return { kind: 'ok' as const, objectKey: row.objectKey };
      };
      let locked = await repo.withSession(sessionId, {}, ready);
      if (locked.kind === 'ok') {
        // Marker first: from here the sweeper deletes everything ≤ 5 min later, even if this
        // request dies before the immediate wipe below.
        await storage.put(finishedMarkerKey(clinicId, sessionId, deps.now()), '', {
          contentType: 'text/plain',
        });
        locked = await repo.withSession(sessionId, {}, async (s) => {
          const again = await ready(s);
          if (again.kind === 'ok') await s.markFinished();
          return again;
        });
      }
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
        if (bundle) {
          const key = await keysOf(deps).get(clinicId, sessionId);
          if (!key) throw new Error('recording key is gone');
          bundleBody = await openBundle(key, bundle.key, bundle.body);
          frames = decodeBundle(bundleBody);
        }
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
      const wiped = await wipeNow(deps, storage, repo, clinicId, sessionId, reason, status);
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
      const at = deps.now();
      const stateOf = (s: SessionTx) => {
        const row = s.row;
        if (!row || row.encounterId !== encounterId) return 'not_found' as const;
        if (row.finishedAt || row.discardedAt || row.wipedAt) return 'closed' as const;
        if (at - row.startedAt.getTime() > MAX_OPEN_MS) return 'too_long' as const;
        if (isLost(deps, row)) return 'lost' as const;
        return 'ok' as const;
      };
      let outcome = await repo.withSession(sessionId, {}, (s) => Promise.resolve(stateOf(s)));
      if (outcome === 'ok') {
        const fresh = aliveMarkerKey(clinicId, sessionId, at);
        await storage.put(fresh, '', { contentType: 'text/plain' });
        outcome = await repo.withSession(sessionId, {}, async (s) => {
          const state = stateOf(s);
          if (state === 'ok') await s.touch();
          return state;
        });
        if (outcome === 'ok') {
          // Older markers only, so two keepalives at once can't delete each other's: there is
          // always one for the sweeper to see.
          for (const k of await storage.list(sessionPrefix(clinicId, sessionId))) {
            const p = parseAudioKey(k);
            if (p?.kind === 'alive' && p.atMs < at) await storage.delete(k);
          }
        } else {
          // Closed meanwhile: the marker has nothing to keep alive.
          await storage.delete(fresh).catch(() => undefined);
        }
      }
      if (outcome === 'not_found') return fail(c, 404, 'session_not_found');
      if (outcome === 'lost') {
        return refuseAndWipe(deps, c, encounterId, sessionId, 'session_closed');
      }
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
      const state = await closeSession(deps, storage, repo, clinicId, encounterId, sessionId);
      // Unknown session: nothing was ever uploaded for it, so there is nothing to wipe.
      if (state === 'absent') return c.json({ wiped: true, objects: 0 }, 200);
      const wiped = await wipeNow(deps, storage, repo, clinicId, sessionId, 'discarded');
      return c.json({ wiped }, 200);
    });
  });
}

const keysOf = (deps: AmbientScribeDeps): RecordingKeys => deps.keys ?? recordingKeys;

/** Open, with stored audio, but this process never had its key: the API restarted meanwhile. */
const isLost = (deps: AmbientScribeDeps, row: SessionRow): boolean =>
  row.objectKey !== null &&
  !row.finishedAt &&
  !row.discardedAt &&
  !row.wipedAt &&
  !keysOf(deps).knows(row.clinicId, row.id);

/** Rounds before an upload that keeps losing to others gives up with `busy` (≤ 3 calls each). */
const MAX_UPLOAD_ROUNDS = 6;

/**
 * Adds one chunk to the session's bundle without holding the database while storage works:
 *
 *   1. lock: session open? consent granted? reserve a key nobody else can get, note the bundle
 *   2. storage: read that bundle, write a new one with the chunk added
 *   3. lock: still open, consent still granted, and still the same bundle? → the new one counts
 *
 * If another upload got in between 2 and 3, the bundle has changed: start again from the new one,
 * so neither chunk is lost. An object that step 3 never accepted sits in the session's folder, so
 * every wipe takes it; its key time is from step 1, before any Finish, so the sweeper's idle rule
 * deletes it in time even if the wipe ran before it was written.
 */
async function storeChunk(
  deps: AmbientScribeDeps,
  storage: ObjectStorage,
  repo: ScribeRepo,
  input: {
    clinicId: string;
    encounterId: string;
    sessionId: string;
    seq: number;
    bytes: Uint8Array;
  },
): Promise<'ok' | 'not_found' | 'closed' | 'too_long' | 'no_consent' | 'lost'> {
  const { clinicId, encounterId, sessionId, seq, bytes } = input;
  const check = async (s: SessionTx) => {
    const row = s.row;
    if (!row || row.encounterId !== encounterId) return 'not_found' as const;
    if (row.finishedAt || row.discardedAt || row.wipedAt) return 'closed' as const;
    if (deps.now() - row.startedAt.getTime() > MAX_SESSION_MS) return 'too_long' as const;
    if (!(await s.voiceConsent())?.granted) return 'no_consent' as const;
    if (isLost(deps, row)) return 'lost' as const;
    return 'ok' as const;
  };
  let goneKey: string | null = null;
  for (let round = 0; round < MAX_UPLOAD_ROUNDS; round += 1) {
    const now = deps.now();
    const start = await repo.withSession(sessionId, { create: { encounterId, now } }, async (s) => {
      const state = await check(s);
      if (state !== 'ok') return { state };
      return { state, base: s.row?.objectKey ?? null, at: await s.reserveUpload(now) };
    });
    if (start.state !== 'ok') return start.state;

    // Null: wiped since the check above. A wipe from here on leaves this upload unreadable.
    const keys = keysOf(deps);
    const lock = await (start.base
      ? keys.get(clinicId, sessionId)
      : keys.forUpload(clinicId, sessionId));
    if (!lock) return 'closed';
    let frames: AudioFrame[] = [];
    if (start.base) {
      // Gone and still current: the sweeper wiped it (its DB audit may still be pending). Never
      // start a new bundle with the earlier audio missing; the browser falls back instead.
      if (start.base === goneKey) return 'closed';
      const current = await storage.get(start.base);
      if (!current) {
        // Or another upload just replaced it: look again.
        goneKey = start.base;
        continue;
      }
      frames = decodeBundle(await openBundle(lock, start.base, current.body));
    }
    const bundle = encodeBundle(upsertFrame(frames, { seq, bytes }));
    const key = bundleKey(clinicId, sessionId, start.at);
    const body = await lockBundle(lock, key, bundle);
    await storage.put(key, body, { contentType: BUNDLE_CONTENT_TYPE });

    // If this throws, the row may or may not point at the new object, so it is left in place.
    const saved = await repo.withSession(sessionId, {}, async (s) => {
      const state = await check(s);
      if (state !== 'ok') return state;
      if ((s.row?.objectKey ?? null) !== start.base) return 'changed' as const;
      await s.saveChunk({
        seq,
        bytes: bytes.byteLength,
        objectKey: key,
        totalBytes: bundle.byteLength,
      });
      return 'ok' as const;
    });
    // The loser of the two goes; if this fails it dies with the session (wipe takes the folder).
    const unused = saved === 'ok' ? start.base : key;
    if (unused) await storage.delete(unused).catch(() => undefined);
    if (saved !== 'changed') return saved;
  }
  throw new BusyError();
}

/**
 * Immediate wipe + audit. Returns whether the audio is confirmed gone; if storage or the DB fails,
 * the Finish marker is still in place and the cron sweeper finishes the job within minutes.
 */
async function wipeNow(
  deps: AmbientScribeDeps,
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
      keys: keysOf(deps),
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
export { createRecordingKeys, type RecordingKeys } from './recording-keys';
export { readVoiceConsent, type VoiceConsent } from './consent';
export { createSqlSweepAudit, createMemoryScribeStore, type SweepAudit } from './repo';
export type { ScribeExtractor, ScribeExtractionInput, ScribeAudioChunk } from './extraction';
export {
  createScribeExtractor,
  createStubExtractor,
  ExtractionUnavailableError,
} from './extraction';
