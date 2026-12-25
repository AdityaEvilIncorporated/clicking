import {
  checkMeter,
  defineDockApi,
  requireRole,
  type DockAiProvider,
  type DockEnv,
  type DockGoogleScribe,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import { postProcess, readEncounter, type ScribeDraft } from '@clinic-os/scribe';
import { isGoogleRefusal, type GoogleRefusal } from '@clinic-os/scribe/google';
import {
  AiError,
  createScribeProvider,
  type AiEnv,
  type ScribeProvider,
} from '@clinic-os/station/ai';
import { IntegrationConfigError, IntegrationModeError } from '@clinic-os/station/integrations';
import type { Context } from 'hono';
import { manifest } from '../manifest';
import { createEmptyRxDraft, mergeDictatedDraft } from './merge';
import {
  buildRepeatLastDraft,
  canApproveRepeatedDraft,
  confirmRepeatedDose,
  RepeatLastRxError,
  type MedicationConfirmation,
  type RepeatLastRxResult,
} from './repeat';
import {
  createMemoryQuickDictateStore,
  createSqlRepo,
  type ClipStatus,
  type EncounterContext,
  type LatestApprovedRx,
  type MemoryAuditRow,
  type MemoryClipRow,
  type MemoryEncounterEntry,
  type MemoryPrescriptionEntry,
  type MemoryQuickDictateStore,
  type QuickDictateRepo,
} from './repo';

/*
 * Mounted at /api/d/quick-dictate/* behind requireDock() by the station (Port 3).
 *
 *   GET  /                           dock liveness (dock-matrix-test)
 *   POST /encounters/:id/dictate     push-to-talk short audio clip (≤ 60 s, ≤ 512 KB)
 *                                    → @clinic-os/scribe readEncounter + postProcess, safety checks
 *                                    → immediate in-memory buffer zeroing + wipe audit
 *   POST /encounters/:id/repeat-last copies the patient's latest approved Rx into a new draft
 *                                    with source_quote=null & needs_confirm indexes (never auto-approves)
 *
 * /dictate needs role owner or doctor and the patient's latest ambient_recording consent, read on
 * every clip (T-065); a refusal is 403 and the clip never leaves memory. repeat-last carries no
 * voice, so it needs neither.
 *
 * Works independently of ambient-scribe and its per-clinic gate (T-023, AGENTS A1.1). The one
 * exception is a clinic on paid Google (T-095): its clips take that path, under all its conditions.
 * Audio is PHI (AGENTS A1.3): never persisted long-term, zeroed in `finally`, never logged.
 */

export const MAX_CLIP_MS = 60_000;
export const MAX_CLIP_BYTES = 512 * 1024;
export const MAX_WIPE_MS = 5 * 60_000;

export const ACCEPTED_AUDIO_MIME_TYPES = [
  'audio/webm',
  'audio/ogg',
  'audio/wav',
  'audio/x-wav',
] as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: string): boolean => UUID_RE.test(v);

export interface QuickDictateDeps {
  repo: (c: Context<DockEnv>) => QuickDictateRepo;
  provider: (
    c: Context<DockEnv>,
  ) => ScribeProvider | DockAiProvider | Promise<ScribeProvider | DockAiProvider>;
  /** Paid Google for this clinic (T-095), or null. Throws when it can't be read. */
  googleScribe?: (c: Context<DockEnv>) => Promise<DockGoogleScribe | null>;
  now: () => number;
  newId: () => string;
}

const envOf = (c: Context<DockEnv>): AiEnv =>
  ((c as unknown as { env?: AiEnv }).env ?? {}) as AiEnv;

export const defaultDeps: QuickDictateDeps = {
  repo: (c) => createSqlRepo(c),
  provider: async (c) => {
    const resolver = c.get('resolveAiProvider');
    if (resolver) return resolver();
    return createScribeProvider(envOf(c));
  },
  googleScribe: async (c) => (await c.get('googleScribe')?.()) ?? null,
  now: () => Date.now(),
  newId: () => crypto.randomUUID(),
};

type ErrorCode =
  | 'invalid_request'
  | 'unsupported_media_type'
  | 'clip_too_long'
  | 'clip_too_large'
  | 'encounter_not_found'
  | 'consent_required'
  | 'scribe_not_live'
  | GoogleRefusal
  | 'no_prior_approved_rx'
  | 'invalid_source_rx'
  | 'extraction_unavailable'
  | 'extraction_failed';

const fail = (
  c: Context<DockEnv>,
  status: 400 | 403 | 404 | 413 | 415 | 502 | 503,
  error: ErrorCode,
  extra: Record<string, unknown> = {},
) => c.json({ error, ...extra }, status);

function parseDurationMs(
  c: Context<DockEnv>,
): { ok: true; value: number } | { ok: false; code: 'invalid_request' | 'clip_too_long' } {
  const raw = c.req.query('durationMs') ?? c.req.header('x-clip-duration-ms');
  if (raw === undefined || raw.trim() === '') return { ok: true, value: 0 };
  if (!/^\d{1,9}$/.test(raw.trim())) return { ok: false, code: 'invalid_request' };
  const n = Number(raw.trim());
  if (!Number.isSafeInteger(n) || n < 0) return { ok: false, code: 'invalid_request' };
  if (n > MAX_CLIP_MS) return { ok: false, code: 'clip_too_long' };
  return { ok: true, value: n };
}

/** Builds the quick-dictate dock API. Tests pass memory deps via `createMemoryQuickDictateStore`. */
export function createQuickDictateApi(deps: QuickDictateDeps = defaultDeps) {
  return defineDockApi(manifest, (r) => {
    r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

    const voiceRole = requireRole('owner', 'doctor');
    const clipMeter = checkMeter(manifest, 'clips_dictated');
    r.post('/encounters/:id/dictate', voiceRole, clipMeter, async (c) => {
      const encounterId = c.req.param('id');
      if (!isUuid(encounterId)) return fail(c, 400, 'invalid_request');

      const duration = parseDurationMs(c);
      if (!duration.ok) return fail(c, 400, duration.code);

      const mimeType =
        (c.req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
      if (!(ACCEPTED_AUDIO_MIME_TYPES as readonly string[]).includes(mimeType)) {
        return fail(c, 415, 'unsupported_media_type');
      }

      const declaredLenRaw = c.req.header('content-length');
      if (declaredLenRaw !== undefined && declaredLenRaw.trim() !== '') {
        const declared = Number(declaredLenRaw);
        if (Number.isFinite(declared) && declared > MAX_CLIP_BYTES) {
          return fail(c, 413, 'clip_too_large');
        }
      }

      const audioBytes = new Uint8Array(await c.req.arrayBuffer());
      const byteLength = audioBytes.byteLength;
      if (byteLength === 0) {
        return fail(c, 400, 'invalid_request');
      }
      if (byteLength > MAX_CLIP_BYTES) {
        audioBytes.fill(0);
        return fail(c, 413, 'clip_too_large');
      }

      const repo = deps.repo(c);
      const encounter = await repo.getEncounterContext(encounterId);
      // Read last, right before the clip is used, so a withdrawal stops the very next clip.
      const consent = encounter ? await repo.getVoiceConsent(encounterId) : null;
      if (!encounter || !consent?.granted) {
        audioBytes.fill(0);
        // The same answer for a missing encounter and another clinic's.
        return fail(c, 403, encounter && consent ? 'consent_required' : 'encounter_not_found');
      }

      // A clinic on paid Google sends sound there or nowhere, and only while nothing is missing.
      let google: DockGoogleScribe | null;
      try {
        google = (await deps.googleScribe?.(c)) ?? null;
      } catch {
        audioBytes.fill(0);
        return fail(c, 503, 'extraction_unavailable');
      }
      if (google?.refusal) {
        audioBytes.fill(0);
        return fail(c, 403, isGoogleRefusal(google.refusal) ? google.refusal : 'scribe_not_live');
      }

      const clipId = deps.newId();
      const startedAt = deps.now();
      await repo.createClip({ clipId, encounterId, durationMs: duration.value });

      let draft: ScribeDraft | null = null;
      let errCode: 'extraction_unavailable' | 'extraction_failed' | null = null;
      let wipedAt: string;

      try {
        const provider = await deps.provider(c);
        // The model first, with no transaction open while it thinks (T-122).
        const reading = await readEncounter({
          provider,
          // The way that was tested for paid Google. Elsewhere dictation stays text first.
          oneStep: google !== null,
          source: { kind: 'audio', bytes: audioBytes, mimeType },
          ...(encounter.formulary.length > 0 ? { formulary: encounter.formulary } : {}),
        });
        draft = await repo.withExtractionDeps(encounter.doctorId, ({ matcher, rules }) =>
          postProcess({ ...reading, matcher, patient: encounter.patient, rules }),
        );
      } catch (err) {
        // Never log or echo provider/parse errors: they can quote transcript or PII (L-039, AGENTS A1.3).
        errCode =
          err instanceof IntegrationModeError ||
          err instanceof IntegrationConfigError ||
          (err instanceof AiError &&
            (err.code === 'config' || err.code === 'residency' || err.code === 'egress'))
            ? 'extraction_unavailable'
            : 'extraction_failed';
      } finally {
        // Ephemeral wipe: zero raw audio bytes in-place immediately (AGENTS A1.3).
        audioBytes.fill(0);
        const wipedWithinMs = Math.max(0, deps.now() - startedAt);
        const wipe = await repo.recordClipWiped({
          clipId,
          status: errCode ? 'failed' : 'wiped',
          durationMs: duration.value,
          bytes: byteLength,
          wipedWithinMs,
        });
        wipedAt = wipe.wipedAt;
      }

      if (errCode || !draft) {
        return fail(
          c,
          errCode === 'extraction_unavailable' ? 503 : 502,
          errCode ?? 'extraction_failed',
          {
            clipId,
            wiped: true,
            wipedAt,
          },
        );
      }

      return c.json({ ok: true, clipId, draft, wipedAt }, 200);
    });

    r.post('/encounters/:id/repeat-last', async (c) => {
      const encounterId = c.req.param('id');
      if (!isUuid(encounterId)) return fail(c, 400, 'invalid_request');

      const repo = deps.repo(c);
      const encounter = await repo.getEncounterContext(encounterId);
      if (!encounter) return fail(c, 404, 'encounter_not_found');

      const latest = await repo.getLatestApprovedRx(encounterId);
      if (!latest) return fail(c, 404, 'no_prior_approved_rx');

      try {
        const repeated = buildRepeatLastDraft(latest.rx, latest.prescriptionId);
        return c.json({ ok: true, ...repeated }, 200);
      } catch (err) {
        if (err instanceof RepeatLastRxError) {
          return fail(c, 400, 'invalid_source_rx');
        }
        return fail(c, 400, 'invalid_request');
      }
    });
  });
}

export const api = createQuickDictateApi();

// Port 1: events this dock consumes (each must be listed in manifest.events.consumes).
export const subscriptions: DockSubscriptions = {};

export {
  buildRepeatLastDraft,
  canApproveRepeatedDraft,
  confirmRepeatedDose,
  createEmptyRxDraft,
  createMemoryQuickDictateStore,
  createSqlRepo,
  mergeDictatedDraft,
  RepeatLastRxError,
};
export type {
  ClipStatus,
  EncounterContext,
  LatestApprovedRx,
  MedicationConfirmation,
  MemoryAuditRow,
  MemoryClipRow,
  MemoryEncounterEntry,
  MemoryPrescriptionEntry,
  MemoryQuickDictateStore,
  QuickDictateRepo,
  RepeatLastRxResult,
};
