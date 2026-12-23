import type { Tx } from '@clinic-os/db/client';
import { loadSafetyRules } from '@clinic-os/db/drugs';
import { clinicTx, sql, type DockEnv } from '@clinic-os/dock-sdk/server';
import type { SafetyPatient, SafetyRules } from '@clinic-os/safety';
import { RxDraftSchema, type RxDraft } from '@clinic-os/schemas';
import {
  createListMatcher,
  NO_PATIENT,
  NO_RULES,
  type DrugMatcher,
  type MasterDrug,
} from '@clinic-os/scribe';
import { createDbDrugMatcher } from '@clinic-os/scribe/db';
import type { Context } from 'hono';
import { readVoiceConsent, type VoiceConsent } from './consent';

/*
 * Persistence for quick-dictate (T-023).
 *
 * SQL implementation runs every query inside clinicTx() (Postgres RLS: clinic_id + has_dock()).
 * Zero audio bytes and zero PHI are written to dk_quick_dictate_clips or audit_logs (AGENTS A1.3).
 * Memory implementation mirrors per-clinic scoping for fast unit tests.
 */

export type ClipStatus = 'processing' | 'completed' | 'wiped' | 'failed';

export interface EncounterContext {
  encounterId: string;
  patientId: string;
  doctorId: string | null;
  patient: SafetyPatient;
  formulary: string[];
}

export interface LatestApprovedRx {
  prescriptionId: string;
  rx: RxDraft;
}

export interface ExtractionDbDeps {
  matcher: DrugMatcher;
  rules: SafetyRules;
}

export interface QuickDictateRepo {
  /** Resolves encounter + safety-only patient attributes (no name/phone) in current clinic. */
  getEncounterContext(encounterId: string): Promise<EncounterContext | null>;
  /** The patient's latest voice consent; null when the encounter isn't in this clinic (RLS). */
  getVoiceConsent(encounterId: string): Promise<VoiceConsent | null>;
  /** Creates a `processing` audit row in `dk_quick_dictate_clips`. */
  createClip(input: { clipId: string; encounterId: string; durationMs: number }): Promise<void>;
  /** Marks the clip wiped and writes a zero-PII `quick_dictate.audio_wiped` audit_logs row. */
  recordClipWiped(input: {
    clipId: string;
    status: 'wiped' | 'failed';
    durationMs: number;
    bytes: number;
    wipedWithinMs: number;
  }): Promise<{ wipedAt: string }>;
  /** Loads the patient's latest `approved` prescription for the clinic (RLS-scoped). */
  getLatestApprovedRx(encounterId: string): Promise<LatestApprovedRx | null>;
  /** Runs `fn` with a clinic-scoped DrugMatcher and curated SafetyRules. */
  withExtractionDeps<T>(
    doctorId: string | null,
    fn: (deps: ExtractionDbDeps) => Promise<T>,
  ): Promise<T>;
}

// ───────────────────────────── SQL ─────────────────────────────

interface EncounterRow extends Record<string, unknown> {
  encounter_id: string;
  patient_id: string;
  doctor_id: string | null;
  age_years: number | null;
  weight_kg: string | number | null;
  allergies: unknown;
}

interface ApprovedRxRow extends Record<string, unknown> {
  id: string;
  structured_rx: unknown;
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

/** SQL repo for one Worker request (clinic + user from c.var.clinic; RLS enforces scoping). */
export function createSqlRepo(c: Context<DockEnv>): QuickDictateRepo {
  const ctx = c.get('clinic');
  if (!ctx) throw new Error('quick-dictate: no clinic context');
  const { clinicId, userId } = ctx;
  const run = <T>(fn: (tx: Tx) => Promise<T>) => clinicTx(c, fn);

  return {
    getVoiceConsent: (encounterId) => run((tx) => readVoiceConsent(tx, encounterId)),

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
             LIMIT 50`)) as unknown as { brand_name: string }[];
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

    async createClip({ clipId, encounterId, durationMs }) {
      await run(async (tx) => {
        await tx.execute(sql`
          INSERT INTO dk_quick_dictate_clips (id, clinic_id, encounter_id, created_by, status, duration_ms)
          VALUES (${clipId}::uuid, ${clinicId}::uuid, ${encounterId}::uuid, ${userId}::uuid, 'processing', ${durationMs})`);
      });
    },

    async recordClipWiped({ clipId, status, durationMs, bytes, wipedWithinMs }) {
      return run(async (tx) => {
        const updated = (await tx.execute<
          { wiped_at: Date | string } & Record<string, unknown>
        >(sql`
          UPDATE dk_quick_dictate_clips
             SET status = ${status},
                 wiped_at = coalesce(wiped_at, now())
           WHERE id = ${clipId}::uuid
          RETURNING wiped_at`)) as unknown as { wiped_at: Date | string }[];
        const rawAt = updated[0]?.wiped_at;
        const wipedAt =
          rawAt instanceof Date
            ? rawAt.toISOString()
            : typeof rawAt === 'string'
              ? new Date(rawAt).toISOString()
              : new Date().toISOString();

        await tx.execute(sql`
          INSERT INTO audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
          VALUES (
            ${clinicId}::uuid,
            ${userId}::uuid,
            'quick_dictate.audio_wiped',
            'quick_dictate_clip',
            ${clipId}::uuid,
            jsonb_build_object(
              'status', ${status}::text,
              'duration_ms', ${durationMs}::int,
              'bytes', ${bytes}::int,
              'wiped_within_ms', ${wipedWithinMs}::int
            )
          )`);
        return { wipedAt };
      });
    },

    async getLatestApprovedRx(encounterId) {
      return run(async (tx) => {
        const rows = (await tx.execute<ApprovedRxRow>(sql`
          SELECT p.id, p.structured_rx
            FROM encounters cur
            JOIN encounters prior
              ON prior.clinic_id = cur.clinic_id
             AND prior.patient_id = cur.patient_id
            JOIN prescriptions p
              ON p.clinic_id = prior.clinic_id
             AND p.encounter_id = prior.id
           WHERE cur.id = ${encounterId}::uuid
             AND p.status = 'approved'
           ORDER BY p.approved_at DESC NULLS LAST, p.created_at DESC, p.version DESC
           LIMIT 1`)) as unknown as ApprovedRxRow[];
        const row = rows[0];
        if (!row) return null;
        const parsed = RxDraftSchema.safeParse(row.structured_rx);
        if (!parsed.success) return null;
        return { prescriptionId: row.id, rx: parsed.data };
      });
    },

    async withExtractionDeps(doctorId, fn) {
      return run(async (tx) => {
        const matcher = createDbDrugMatcher(tx, { doctorId });
        const rules = await loadSafetyRules(tx);
        return fn({ matcher, rules });
      });
    },
  };
}

// ───────────────────────────── memory (tests) ─────────────────────────────

export interface MemoryClipRow {
  id: string;
  clinicId: string;
  encounterId: string;
  createdBy: string;
  status: ClipStatus;
  durationMs: number;
  wipedAt: string | null;
  createdAt: string;
}

export interface MemoryAuditRow {
  clinicId: string;
  actorUserId: string;
  action: 'quick_dictate.audio_wiped';
  entityType: 'quick_dictate_clip';
  entityId: string;
  metadata: {
    status: 'wiped' | 'failed';
    duration_ms: number;
    bytes: number;
    wiped_within_ms: number;
  };
}

export interface MemoryEncounterEntry {
  clinicId: string;
  encounterId: string;
  patientId: string;
  doctorId?: string | null;
  patient?: SafetyPatient;
  formulary?: string[];
}

export interface MemoryPrescriptionEntry {
  id: string;
  clinicId: string;
  patientId: string;
  encounterId: string;
  status: 'draft' | 'approved';
  rx: RxDraft;
  approvedAt: string | null;
}

export interface MemoryQuickDictateStore {
  clips: Map<string, MemoryClipRow>;
  audit: MemoryAuditRow[];
  encounters: Map<string, MemoryEncounterEntry>;
  /** Latest voice consent per `<clinic>/<patient>`; missing = never recorded (refused). */
  consents: Map<string, VoiceConsent>;
  prescriptions: MemoryPrescriptionEntry[];
  drugs: MasterDrug[];
  rules: SafetyRules;
  now: () => number;
  addEncounter(entry: MemoryEncounterEntry): void;
  addPrescription(entry: MemoryPrescriptionEntry): void;
  forRequest(ctx: { clinicId: string; userId: string }): QuickDictateRepo;
}

export function createMemoryQuickDictateStore(
  opts: { now?: () => number; drugs?: MasterDrug[]; rules?: SafetyRules } = {},
): MemoryQuickDictateStore {
  const store: MemoryQuickDictateStore = {
    clips: new Map(),
    audit: [],
    encounters: new Map(),
    consents: new Map(),
    prescriptions: [],
    drugs: opts.drugs ?? [],
    rules: opts.rules ?? NO_RULES,
    now: opts.now ?? (() => Date.now()),
    addEncounter(entry) {
      store.encounters.set(`${entry.clinicId}/${entry.encounterId}`, entry);
    },
    addPrescription(entry) {
      store.prescriptions.push(entry);
    },
    forRequest(ctx) {
      return {
        getVoiceConsent(encounterId) {
          const hit = store.encounters.get(`${ctx.clinicId}/${encounterId}`);
          if (!hit) return Promise.resolve(null);
          return Promise.resolve(
            store.consents.get(`${ctx.clinicId}/${hit.patientId}`) ?? {
              granted: false,
              noticeVersion: null,
            },
          );
        },
        getEncounterContext(encounterId) {
          const hit = store.encounters.get(`${ctx.clinicId}/${encounterId}`);
          if (!hit) return Promise.resolve(null);
          return Promise.resolve({
            encounterId: hit.encounterId,
            patientId: hit.patientId,
            doctorId: hit.doctorId ?? null,
            patient: hit.patient ?? NO_PATIENT,
            formulary: hit.formulary ?? [],
          });
        },
        createClip({ clipId, encounterId, durationMs }) {
          store.clips.set(clipId, {
            id: clipId,
            clinicId: ctx.clinicId,
            encounterId,
            createdBy: ctx.userId,
            status: 'processing',
            durationMs,
            wipedAt: null,
            createdAt: new Date(store.now()).toISOString(),
          });
          return Promise.resolve();
        },
        recordClipWiped({ clipId, status, durationMs, bytes, wipedWithinMs }) {
          const wipedAt = new Date(store.now()).toISOString();
          const row = store.clips.get(clipId);
          if (row && row.clinicId === ctx.clinicId) {
            row.status = status;
            row.wipedAt = row.wipedAt ?? wipedAt;
          }
          store.audit.push({
            clinicId: ctx.clinicId,
            actorUserId: ctx.userId,
            action: 'quick_dictate.audio_wiped',
            entityType: 'quick_dictate_clip',
            entityId: clipId,
            metadata: {
              status,
              duration_ms: durationMs,
              bytes,
              wiped_within_ms: wipedWithinMs,
            },
          });
          return Promise.resolve({ wipedAt: row?.wipedAt ?? wipedAt });
        },
        getLatestApprovedRx(encounterId) {
          const enc = store.encounters.get(`${ctx.clinicId}/${encounterId}`);
          if (!enc) return Promise.resolve(null);
          const approved = store.prescriptions
            .filter(
              (p) =>
                p.clinicId === ctx.clinicId &&
                p.patientId === enc.patientId &&
                p.status === 'approved',
            )
            .sort((a, b) => (b.approvedAt ?? '').localeCompare(a.approvedAt ?? ''));
          const latest = approved[0];
          if (!latest) return Promise.resolve(null);
          return Promise.resolve({ prescriptionId: latest.id, rx: latest.rx });
        },
        withExtractionDeps(_doctorId, fn) {
          return fn({
            matcher: createListMatcher(store.drugs),
            rules: store.rules,
          });
        },
      };
    },
  };
  return store;
}
