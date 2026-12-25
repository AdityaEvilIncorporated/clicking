import type { Db, Tx } from '@clinic-os/db/client';
import { loadSafetyRules } from '@clinic-os/db/drugs';
import { clinicTx, sql, type DockEnv } from '@clinic-os/dock-sdk/server';
import type { SafetyPatient, SafetyRules } from '@clinic-os/safety';
import {
  createListMatcher,
  NO_PATIENT,
  NO_RULES,
  type DrugMatcher,
  type MasterDrug,
  type ScribeDraft,
} from '@clinic-os/scribe';
import { createDbDrugMatcher, loadAiDraft, saveAiDraft, ScribeDbError } from '@clinic-os/scribe/db';
import type { Context } from 'hono';
import { readVoiceConsent, type VoiceConsent } from './consent';
import { BusyError, DB_WAIT_MS, isDbTimeout, withLimit, type Limit } from './limits';

/*
 * Session bookkeeping for capture (ids, counts, times; never audio or PHI). Two implementations:
 * SQL (patient DB through clinicTx, under RLS: dk_ambient_scribe_* need has_dock) and memory
 * (unit tests and the e2e fake server). Both serialise work on one session (SQL: FOR UPDATE).
 *
 * Every method is one transaction on the request's only patient DB connection: never call storage
 * inside withSession (T-112, see limits.ts).
 */

export type WipeReason =
  | 'extracted'
  | 'extraction_failed'
  | 'discarded'
  | 'sweeper_finished'
  | 'sweeper_idle'
  | 'orphan'
  | 'consent_withdrawn'
  | 'scribe_off';

export type ExtractionState = 'running' | 'done' | 'failed' | 'unavailable';

/** Most-used saved medicines whose names go to the model: it misspells names it was not given (T-125). */
const NAMES_SENT = 300;

export interface SessionRow {
  id: string;
  clinicId: string;
  encounterId: string;
  startedAt: Date;
  /** Time in the newest bundle key handed out (reserveUpload); only ever grows. */
  lastChunkAt: Date;
  /** Last chunk or keepalive. */
  lastSeenAt: Date;
  chunkCount: number;
  audioBytes: number;
  objectKey: string | null;
  finishedAt: Date | null;
  discardedAt: Date | null;
  wipedAt: Date | null;
  extraction: ExtractionState | null;
}

export interface EncounterContext {
  encounterId: string;
  patientId: string;
  doctorId: string | null;
  patient: SafetyPatient;
  formulary: string[];
}

export interface ExtractionDbDeps {
  matcher: DrugMatcher;
  rules: SafetyRules;
}

export interface SessionTx {
  /** The locked row, or null if it does not exist (and wasn't created). */
  readonly row: SessionRow | null;
  /** Consent re-read inside the lock, for the session's own encounter (T-065). */
  voiceConsent(): Promise<VoiceConsent | null>;
  chunkSeqs(): Promise<number[]>;
  /**
   * Reserves the time for a new bundle's key: `now`, or later if that was already handed out. Two
   * uploads can therefore never write the same object.
   */
  reserveUpload(now: number): Promise<number>;
  /** Upserts the chunk row and points the session at its new bundle. */
  saveChunk(input: {
    seq: number;
    bytes: number;
    objectKey: string;
    totalBytes: number;
  }): Promise<void>;
  /** Keepalive: the browser still has this session open. */
  touch(): Promise<void>;
  markFinished(): Promise<void>;
  markDiscarded(): Promise<void>;
}

export interface ScribeRepo {
  /** The patient's latest voice consent; null when the encounter isn't in this clinic (RLS). */
  voiceConsent(encounterId: string): Promise<VoiceConsent | null>;
  /** Resolves encounter + safety-only patient attributes (no name/phone) in current clinic. */
  getEncounterContext(encounterId: string): Promise<EncounterContext | null>;
  /** Runs `fn` with a clinic-scoped DrugMatcher and curated SafetyRules. */
  withExtractionDeps<T>(
    doctorId: string | null,
    fn: (deps: ExtractionDbDeps) => Promise<T>,
  ): Promise<T>;
  /** Persists `ai_draft_rx` via `saveAiDraft` when prescription version 1 does not already exist. */
  saveDraftIfMissing(
    encounterId: string,
    draft: ScribeDraft,
  ): Promise<{ saved: boolean; prescriptionId?: string }>;
  /** The scribe draft saved for this visit at or after `since`; null when there is none. */
  savedDraft(encounterId: string, since: Date): Promise<ScribeDraft | null>;
  /** Runs fn with the session row locked; `create` inserts it first when missing. */
  withSession<T>(
    sessionId: string,
    opts: { create?: { encounterId: string; now: number } },
    fn: (s: SessionTx) => Promise<T>,
  ): Promise<T>;
  /** Marks the session wiped and writes the audit_logs row (actor = current user, ids only). */
  recordWipe(input: {
    sessionId: string;
    reason: WipeReason;
    objects: number;
    extraction?: ExtractionState;
  }): Promise<void>;
}

/** The sweeper's audit hook (no user): SQL calls dk_ambient_scribe_record_sweep. */
export interface SweepAudit {
  recordSweep(input: {
    clinicId: string;
    sessionId: string;
    reason: 'sweeper_finished' | 'sweeper_idle' | 'orphan';
    objects: number;
  }): Promise<boolean>;
}

// ───────────────────────────── SQL ─────────────────────────────

type Row = {
  id: string;
  clinic_id: string;
  encounter_id: string;
  started_at: Date | string;
  last_chunk_at: Date | string;
  last_seen_at: Date | string;
  chunk_count: number;
  audio_bytes: number | string;
  object_key: string | null;
  finished_at: Date | string | null;
  discarded_at: Date | string | null;
  wiped_at: Date | string | null;
  extraction: ExtractionState | null;
};

interface EncounterRow extends Record<string, unknown> {
  encounter_id: string;
  patient_id: string;
  doctor_id: string | null;
  age_years: number | null;
  weight_kg: string | number | null;
  allergies: unknown;
}

function parseAllergies(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim() !== '') {
      out.push(item.trim());
    } else if (
      item !== null &&
      typeof item === 'object' &&
      'substance' in item &&
      typeof (item as { substance?: unknown }).substance === 'string'
    ) {
      const s = ((item as { substance: string }).substance ?? '').trim();
      if (s !== '') out.push(s);
    }
  }
  return out;
}

const date = (v: Date | string): Date => (v instanceof Date ? v : new Date(v));
const dateOrNull = (v: Date | string | null): Date | null => (v === null ? null : date(v));

function toSession(r: Row): SessionRow {
  return {
    id: r.id,
    clinicId: r.clinic_id,
    encounterId: r.encounter_id,
    startedAt: date(r.started_at),
    lastChunkAt: date(r.last_chunk_at),
    lastSeenAt: date(r.last_seen_at),
    chunkCount: r.chunk_count,
    audioBytes: Number(r.audio_bytes),
    objectKey: r.object_key,
    finishedAt: dateOrNull(r.finished_at),
    discardedAt: dateOrNull(r.discarded_at),
    wipedAt: dateOrNull(r.wiped_at),
    extraction: r.extraction,
  };
}

/** Strictly later than every time handed out before, so bundle keys are unique per session. */
const nextUploadTime = (row: SessionRow | null, now: number): number =>
  row ? Math.max(now, row.lastChunkAt.getTime() + 1) : now;

const SESSION_COLS = sql.raw(
  'id, clinic_id, encounter_id, started_at, last_chunk_at, last_seen_at, chunk_count, audio_bytes, object_key, finished_at, discarded_at, wiped_at, extraction',
);

/** Below DB_WAIT_MS, so Postgres ends the wait and frees the connection before the timer does. */
const LOCK_WAIT = `${DB_WAIT_MS - 1_000}ms`;

/** SQL repo for one request (clinic + user from c.var.clinic; RLS does the scoping). */
export function createSqlRepo(c: Context<DockEnv>): ScribeRepo {
  const ctx = c.get('clinic');
  if (!ctx) throw new Error('ambient-scribe: no clinic context');
  const { clinicId, userId } = ctx;
  /**
   * One transaction, limited: the server gives up on locks and statements first, and the timer
   * covers the wait for a connection. A transaction that outlives the limit rolls back.
   */
  const run = async <T>(fn: (tx: Tx, limit: Limit) => Promise<T>): Promise<T> => {
    try {
      return await withLimit(DB_WAIT_MS, (limit) =>
        clinicTx(c, async (tx) => {
          limit.check();
          await tx.execute(
            sql`SELECT set_config('lock_timeout', ${LOCK_WAIT}, true), set_config('statement_timeout', ${LOCK_WAIT}, true)`,
          );
          const out = await fn(tx, limit);
          limit.check();
          return out;
        }),
      );
    } catch (err) {
      throw isDbTimeout(err) ? new BusyError() : err;
    }
  };

  return {
    voiceConsent: (encounterId) => run((tx) => readVoiceConsent(tx, encounterId)),

    async getEncounterContext(encounterId) {
      return run(async (tx) => {
        const rows = (await tx.execute<EncounterRow>(sql`
          SELECT e.id AS encounter_id,
                 e.patient_id,
                 e.doctor_id,
                 p.age_years,
                 p.weight_kg,
                 p.allergies
            FROM encounters e
            JOIN patients p ON p.clinic_id = e.clinic_id AND p.id = e.patient_id
           WHERE e.id = ${encounterId}::uuid
           LIMIT 1`)) as unknown as EncounterRow[];
        const row = rows[0];
        if (!row) return null;

        let formulary: string[] = [];
        if (row.doctor_id) {
          const fRows = (await tx.execute<{ brand_name: string } & Record<string, unknown>>(sql`
            SELECT d.brand_name
              FROM doctor_formulary f
              JOIN drugs_master d ON d.id = f.drug_id
             WHERE f.doctor_id = ${row.doctor_id}::uuid
             ORDER BY f.use_count DESC, d.brand_name ASC
             LIMIT ${NAMES_SENT}`)) as unknown as { brand_name: string }[];
          formulary = fRows.map((r) => r.brand_name);
        }

        const weight =
          row.weight_kg === null || row.weight_kg === undefined ? null : Number(row.weight_kg);
        return {
          encounterId: row.encounter_id,
          patientId: row.patient_id,
          doctorId: row.doctor_id,
          patient: {
            age_years: row.age_years,
            weight_kg: weight !== null && Number.isFinite(weight) ? weight : null,
            allergies: parseAllergies(row.allergies),
          },
          formulary,
        };
      });
    },

    async withExtractionDeps(doctorId, fn) {
      return run(async (tx, limit) => {
        const matcher = createDbDrugMatcher(tx, { doctorId });
        const rules = await loadSafetyRules(tx);
        // Many small lookups can add up; each query keeps its statement_timeout.
        limit.stop();
        return fn({ matcher, rules });
      });
    },

    async saveDraftIfMissing(encounterId, draft) {
      return run(async (tx) => {
        const existing = (await tx.execute<{ id: string } & Record<string, unknown>>(sql`
          SELECT id FROM prescriptions
           WHERE encounter_id = ${encounterId}::uuid
             AND version = 1
           LIMIT 1`)) as unknown as { id: string }[];
        if (existing[0]) return { saved: false };
        try {
          const { prescriptionId } = await saveAiDraft(tx, { encounterId, draft });
          return { saved: true, prescriptionId };
        } catch (err) {
          if (err instanceof ScribeDbError && err.code === 'exists') {
            return { saved: false };
          }
          throw err;
        }
      });
    },

    savedDraft: (encounterId, since) =>
      run(async (tx) => {
        const [row] = await tx.execute<{ id: string } & Record<string, unknown>>(sql`
          SELECT id FROM prescriptions
           WHERE encounter_id = ${encounterId}::uuid AND version = 1 AND ai_draft_rx IS NOT NULL
             AND created_at >= ${since.toISOString()}::timestamptz`);
        return row ? loadAiDraft(tx, encounterId) : null;
      }),

    withSession(sessionId, opts, fn) {
      return run(async (tx) => {
        if (opts.create) {
          await tx.execute(sql`
            INSERT INTO dk_ambient_scribe_sessions (id, clinic_id, encounter_id, created_by, last_chunk_at)
            VALUES (${sessionId}::uuid, ${clinicId}::uuid, ${opts.create.encounterId}::uuid, ${userId}::uuid,
                    ${new Date(opts.create.now).toISOString()}::timestamptz)
            -- No target: two first uploads can also collide on UNIQUE (clinic_id, id).
            ON CONFLICT DO NOTHING`);
        }
        const [found] = await tx.execute<Row>(
          sql`SELECT ${SESSION_COLS} FROM dk_ambient_scribe_sessions WHERE id = ${sessionId}::uuid FOR UPDATE`,
        );
        const row = found ? toSession(found) : null;
        const s: SessionTx = {
          row,
          voiceConsent: () => (row ? readVoiceConsent(tx, row.encounterId) : Promise.resolve(null)),
          async chunkSeqs() {
            const rows = await tx.execute<{ seq: number }>(
              sql`SELECT seq FROM dk_ambient_scribe_chunks WHERE session_id = ${sessionId}::uuid ORDER BY seq`,
            );
            return rows.map((r) => r.seq);
          },
          async reserveUpload(now) {
            const at = nextUploadTime(row, now);
            await tx.execute(sql`
              UPDATE dk_ambient_scribe_sessions SET last_chunk_at = ${new Date(at).toISOString()}::timestamptz
               WHERE id = ${sessionId}::uuid`);
            return at;
          },
          async saveChunk({ seq, bytes, objectKey, totalBytes }) {
            await tx.execute(sql`
              INSERT INTO dk_ambient_scribe_chunks (clinic_id, session_id, seq, bytes)
              VALUES (${clinicId}::uuid, ${sessionId}::uuid, ${seq}, ${bytes})
              ON CONFLICT (session_id, seq) DO UPDATE SET bytes = EXCLUDED.bytes, uploaded_at = now()`);
            await tx.execute(sql`
              UPDATE dk_ambient_scribe_sessions
                 SET object_key = ${objectKey}, last_seen_at = now(), audio_bytes = ${totalBytes},
                     chunk_count = (SELECT count(*) FROM dk_ambient_scribe_chunks WHERE session_id = ${sessionId}::uuid)
               WHERE id = ${sessionId}::uuid`);
          },
          async touch() {
            await tx.execute(
              sql`UPDATE dk_ambient_scribe_sessions SET last_seen_at = now() WHERE id = ${sessionId}::uuid`,
            );
          },
          async markFinished() {
            await tx.execute(sql`
              UPDATE dk_ambient_scribe_sessions SET finished_at = now(), extraction = 'running'
               WHERE id = ${sessionId}::uuid AND finished_at IS NULL AND discarded_at IS NULL`);
          },
          async markDiscarded() {
            await tx.execute(sql`
              UPDATE dk_ambient_scribe_sessions SET discarded_at = now()
               WHERE id = ${sessionId}::uuid AND finished_at IS NULL AND discarded_at IS NULL`);
          },
        };
        return fn(s);
      });
    },

    async recordWipe({ sessionId, reason, objects, extraction }) {
      await run(async (tx) => {
        await tx.execute(sql`
          UPDATE dk_ambient_scribe_sessions
             SET wiped_at = coalesce(wiped_at, now()),
                 wipe_reason = coalesce(wipe_reason, ${reason}),
                 extraction = coalesce(${extraction ?? null}::text, extraction)
           WHERE id = ${sessionId}::uuid`);
        await tx.execute(sql`
          INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
          VALUES (${clinicId}::uuid, ${userId}::uuid, 'scribe.audio_wiped', 'scribe_session', ${sessionId}::uuid,
                  jsonb_build_object('reason', ${reason}::text, 'objects', ${objects}::int, 'by', 'request'))`);
      });
    },
  };
}

/** Sweeper audit on each clinic's own patient DB (the T-018 router's getClinicDb, no user). */
export function createSqlSweepAudit(getClinicDb: (clinicId: string) => Promise<Db>): SweepAudit {
  return {
    async recordSweep({ clinicId, sessionId, reason, objects }) {
      // Limited too: a wait that runs out is an audit error, so the marker stays for the next run.
      return withLimit(DB_WAIT_MS, async () => {
        const db = await getClinicDb(clinicId);
        return db.transaction(async (tx) => {
          await tx.execute(sql`SELECT set_config('lock_timeout', ${LOCK_WAIT}, true)`);
          const [row] = await tx.execute<{ ok: boolean }>(
            sql`SELECT dk_ambient_scribe_record_sweep(${clinicId}::uuid, ${sessionId}::uuid, ${reason}, ${objects}) AS ok`,
          );
          return row?.ok === true;
        });
      });
    },
  };
}

// ───────────────────────────── memory ─────────────────────────────

/** Mirrors dk_ambient_scribe_record_sweep's due rule (0003_idle_check.sql). */
const SQL_IDLE_MS = 180_000;
const SQL_MAX_OPEN_MS = 90 * 60_000;

export interface MemoryAuditRow {
  clinicId: string;
  actorUserId: string | null;
  action: 'scribe.audio_wiped';
  entityId: string;
  metadata: { reason: WipeReason; objects: number; by: 'request' | 'sweeper' };
}

export interface MemoryScribeStore {
  sessions: Map<string, SessionRow & { wipeReason: WipeReason | null }>;
  chunks: Map<string, Map<number, number>>;
  encounters: Set<string>;
  encounterContexts: Map<string, EncounterContext>;
  /** Latest voice consent per `<clinic>/<encounter>`; missing = never recorded (refused). */
  consents: Map<string, VoiceConsent>;
  prescriptions: Map<string, ScribeDraft>;
  /** When each of `prescriptions` was saved. */
  savedAt: Map<string, number>;
  drugs: MasterDrug[];
  rules: SafetyRules;
  audit: MemoryAuditRow[];
  /** Repo for one request as this clinic/user. */
  forRequest(ctx: { clinicId: string; userId: string }): ScribeRepo;
  sweepAudit: SweepAudit;
  /** Clock used for timestamps (tests move it). */
  now: () => number;
}

/** In-memory repo with the SQL repo's semantics (per-clinic visibility, one lock per session). */
export function createMemoryScribeStore(
  opts: { now?: () => number; drugs?: MasterDrug[]; rules?: SafetyRules } = {},
): MemoryScribeStore {
  const locks = new Map<string, Promise<unknown>>();
  const store: MemoryScribeStore = {
    sessions: new Map(),
    chunks: new Map(),
    encounters: new Set(),
    encounterContexts: new Map(),
    consents: new Map(),
    prescriptions: new Map(),
    savedAt: new Map(),
    drugs: opts.drugs ?? [],
    rules: opts.rules ?? NO_RULES,
    audit: [],
    now: opts.now ?? (() => Date.now()),
    forRequest(ctx) {
      const visible = (id: string) => {
        const s = store.sessions.get(id);
        return s && s.clinicId === ctx.clinicId ? s : undefined;
      };
      const voiceConsent = (encounterId: string): Promise<VoiceConsent | null> => {
        const key = `${ctx.clinicId}/${encounterId}`;
        if (!store.encounters.has(key) && !store.encounterContexts.has(key)) {
          return Promise.resolve(null);
        }
        return Promise.resolve(store.consents.get(key) ?? { granted: false, noticeVersion: null });
      };
      return {
        voiceConsent,
        getEncounterContext: (encounterId) => {
          const key = `${ctx.clinicId}/${encounterId}`;
          const explicit = store.encounterContexts.get(key);
          if (explicit) return Promise.resolve(explicit);
          if (!store.encounters.has(key)) return Promise.resolve(null);
          return Promise.resolve({
            encounterId,
            patientId: encounterId,
            doctorId: null,
            patient: NO_PATIENT,
            formulary: [],
          });
        },
        withExtractionDeps: (_doctorId, fn) =>
          fn({
            matcher: createListMatcher(store.drugs),
            rules: store.rules,
          }),
        saveDraftIfMissing: (encounterId, draft) => {
          const key = `${ctx.clinicId}/${encounterId}`;
          if (store.prescriptions.has(key)) return Promise.resolve({ saved: false });
          store.prescriptions.set(key, draft);
          store.savedAt.set(key, store.now());
          return Promise.resolve({ saved: true, prescriptionId: encounterId });
        },
        savedDraft: (encounterId, since) => {
          const key = `${ctx.clinicId}/${encounterId}`;
          const fresh = (store.savedAt.get(key) ?? -1) >= since.getTime();
          return Promise.resolve((fresh && store.prescriptions.get(key)) || null);
        },
        async withSession(sessionId, o, fn) {
          const prev = locks.get(sessionId) ?? Promise.resolve();
          let release: () => void = () => undefined;
          const mine = new Promise<void>((r) => (release = r));
          locks.set(
            sessionId,
            prev.then(() => mine),
          );
          await prev;
          try {
            const at = new Date(store.now());
            if (o.create && !store.sessions.has(sessionId)) {
              store.sessions.set(sessionId, {
                id: sessionId,
                clinicId: ctx.clinicId,
                encounterId: o.create.encounterId,
                startedAt: at,
                lastChunkAt: new Date(o.create.now),
                lastSeenAt: at,
                chunkCount: 0,
                audioBytes: 0,
                objectKey: null,
                finishedAt: null,
                discardedAt: null,
                wipedAt: null,
                extraction: null,
                wipeReason: null,
              });
            }
            const row = visible(sessionId);
            const tx: SessionTx = {
              row: row ? { ...row } : null,
              voiceConsent: () => (row ? voiceConsent(row.encounterId) : Promise.resolve(null)),
              chunkSeqs: () =>
                Promise.resolve(
                  [...(store.chunks.get(sessionId)?.keys() ?? [])].sort((a, b) => a - b),
                ),
              reserveUpload(now) {
                const s = visible(sessionId);
                const at = nextUploadTime(s ?? null, now);
                if (s) s.lastChunkAt = new Date(at);
                return Promise.resolve(at);
              },
              saveChunk({ seq, bytes, objectKey, totalBytes }) {
                const s = visible(sessionId);
                if (!s) return Promise.reject(new Error('no session'));
                const m = store.chunks.get(sessionId) ?? new Map<number, number>();
                m.set(seq, bytes);
                store.chunks.set(sessionId, m);
                Object.assign(s, {
                  objectKey,
                  lastSeenAt: new Date(store.now()),
                  chunkCount: m.size,
                  audioBytes: totalBytes,
                });
                return Promise.resolve();
              },
              touch() {
                const s = visible(sessionId);
                if (s) s.lastSeenAt = new Date(store.now());
                return Promise.resolve();
              },
              markFinished() {
                const s = visible(sessionId);
                if (s && !s.finishedAt && !s.discardedAt) {
                  s.finishedAt = new Date(store.now());
                  s.extraction = 'running';
                }
                return Promise.resolve();
              },
              markDiscarded() {
                const s = visible(sessionId);
                if (s && !s.finishedAt && !s.discardedAt) s.discardedAt = new Date(store.now());
                return Promise.resolve();
              },
            };
            return await fn(tx);
          } finally {
            release();
          }
        },
        recordWipe({ sessionId, reason, objects, extraction }) {
          const s = visible(sessionId);
          if (s) {
            s.wipedAt ??= new Date(store.now());
            s.wipeReason ??= reason;
            if (extraction) s.extraction = extraction;
          }
          store.audit.push({
            clinicId: ctx.clinicId,
            actorUserId: ctx.userId,
            action: 'scribe.audio_wiped',
            entityId: sessionId,
            metadata: { reason, objects, by: 'request' },
          });
          return Promise.resolve();
        },
      };
    },
    sweepAudit: {
      recordSweep({ clinicId, sessionId, reason, objects }) {
        const s = store.sessions.get(sessionId);
        if (!s || s.clinicId !== clinicId) return Promise.resolve(false);
        const due =
          s.finishedAt !== null ||
          s.discardedAt !== null ||
          s.wipedAt !== null ||
          store.now() - s.lastSeenAt.getTime() >= SQL_IDLE_MS ||
          store.now() - s.startedAt.getTime() >= SQL_MAX_OPEN_MS;
        if (!due) return Promise.resolve(false);
        s.wipedAt ??= new Date(store.now());
        s.wipeReason ??= reason;
        store.audit.push({
          clinicId,
          actorUserId: null,
          action: 'scribe.audio_wiped',
          entityId: sessionId,
          metadata: { reason, objects, by: 'sweeper' },
        });
        return Promise.resolve(true);
      },
    },
  };
  return store;
}
