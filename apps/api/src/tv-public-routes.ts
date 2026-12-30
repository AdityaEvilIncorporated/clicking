// Public C3 waiting-room TV board API routes (T-044).
// Unauthenticated endpoints under `/api/public/tv/:deviceCode` and `/api/public/tv/:deviceCode/stream`
// backed by `public.dk_tv_board_resolve_device` + `app.lookup_tv_board_queue` (`clinic_security` SECURITY DEFINER).
// Zero phone numbers, zero allergies, zero clinical notes, and patient first names only when device.show_patient_name = true.
import type { Db } from '@clinic-os/db/client';
import { ClinicDbError } from '@clinic-os/db/router';
import { resolveSettings, SHARED_SETTINGS } from '@clinic-os/dock-sdk';
import { settings as tvSettings } from '@clinic-os/dock-tv-board/manifest';
import {
  SSE_HEADERS,
  encodeSseComment,
  type RealtimeBroker,
  type RealtimeMessage,
} from '@clinic-os/station/realtime';
import { sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import type { SettingsRouteVariables } from './settings-routes';

type C = Context<{ Variables: SettingsRouteVariables }>;

export interface TvBoardTokenItem {
  token: string;
  tokenNumber: number;
  displayName: string | null;
  doctorName?: string | null;
  cabinLabel?: string | null;
}

export interface TvBoardNowServingItem extends TvBoardTokenItem {
  cabinLabel: string;
  doctorName?: string | null;
}

export interface TvBoardSnapshot {
  ok: true;
  deviceCode: string;
  clinic: {
    name: string;
    slug: string | null;
    cabinLabel: string;
    doctorDisplay: string | null;
  };
  settings: {
    showPatientName: boolean;
    showQrFooter: boolean;
    qrCheckinPath: string | null;
    tokenPrefix: string;
  };
  nowServing: TvBoardNowServingItem | null;
  nowServingList?: TvBoardNowServingItem[];
  nextTokens: TvBoardTokenItem[];
  updatedAt: string;
}

export interface ResolvedTvBoard {
  clinicId: string;
  snapshot: TvBoardSnapshot;
}

export interface PublicTvRouteOptions {
  /** Resolves the clinic's RealtimeBroker for SSE updates (defaults to app's RealtimeBroker). */
  resolveRealtimeBroker?: (c: C) => Promise<RealtimeBroker | null>;
  /** Opens a fresh short-lived DB handle when refreshing board state inside an active SSE stream. */
  refreshBoardState?: (c: C, deviceCode: string) => Promise<ResolvedTvBoard | null>;
  /** Max SSE stream duration in ms before closing cleanly so EventSource reconnects (L-050). */
  sseMaxDurationMs?: number;
  /** Max event-driven DB refreshes per SSE stream before closing cleanly (L-050). */
  sseMaxRefreshes?: number;
  /** Heartbeat interval in ms (default 15_000; 0 disables). */
  sseHeartbeatMs?: number;
  /** Optional test override so unit tests can run without Postgres. */
  lookupBoardState?: (deviceCode: string) => Promise<ResolvedTvBoard | null>;
}

const DEVICE_CODE_WITH_CLINIC_RE = /^tv-([0-9a-f]{32})-([a-z0-9]{6,24})$/i;
const DEVICE_CODE_RE = /^tv-[a-z0-9]{6,32}-[a-z0-9]{6,24}$/i;
const DEFAULT_MAX_SSE_REFRESHES = 10;
const RELEVANT_EVENTS = new Set(['queue.updated', 'encounter.created', 'rx.approved']);

class DbNotConfiguredError extends Error {}
export class TvDockDisabledError extends Error {}

function fail(c: C, status: 403 | 404 | 503, code: string, error: string) {
  return c.json({ ok: false, code, error }, status);
}

function sqlCodeOf(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const direct = (err as { code?: unknown }).code;
  if (typeof direct === 'string') return direct;
  const cause = (err as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object') {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === 'string') return nested;
  }
  return null;
}

function clinicIdFromDeviceCode(deviceCode: string): string | null {
  const m = DEVICE_CODE_WITH_CLINIC_RE.exec(deviceCode);
  if (!m?.[1]) return null;
  const h = m[1].toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

function needDbs(c: C) {
  const dbs = c.get('dbs');
  if (!dbs) throw new DbNotConfiguredError('Database is not configured');
  return dbs;
}

async function queryTvBoardState(
  controlDb: Db | null,
  db: Db,
  deviceCode: string,
): Promise<ResolvedTvBoard | null> {
  const devRows = await db.execute<Record<string, unknown>>(
    sql`SELECT clinic_id,
               device_code,
               label,
               cabin_label,
               clinic_name,
               clinic_slug,
               doctor_display,
               doctor_id,
               show_patient_name,
               show_qr_footer,
               qr_checkin_enabled,
               app.public_dock_setting(clinic_id, 'tv-board') AS token_prefix
          FROM public.dk_tv_board_resolve_device_v2(${deviceCode})`,
  );
  const dev = devRows[0];
  if (!dev) return null;

  const clinicId = String(dev.clinic_id);
  const showPatientName = dev.show_patient_name === true;
  const showQrFooter = dev.show_qr_footer === true;
  const qrCheckinEnabled = dev.qr_checkin_enabled === true;
  const clinicSlug = typeof dev.clinic_slug === 'string' ? dev.clinic_slug : null;
  const cabinLabel = String(dev.cabin_label ?? 'Cabin 1');
  const scopedDoctorId = typeof dev.doctor_id === 'string' ? dev.doctor_id : null;

  const { token_prefix: tokenPrefix } = resolveSettings('tv-board', tvSettings, [
    { dock_id: SHARED_SETTINGS, key: 'token_prefix', value: dev.token_prefix },
  ]);

  const queueRows = await db.execute<Record<string, unknown>>(
    sql`SELECT encounter_id, doctor_id, token_number, status, display_name
          FROM app.lookup_tv_board_queue_v2(${clinicId}::uuid, ${showPatientName}::boolean, ${scopedDoctorId}::uuid)`,
  );

  const doctorMap = new Map<string, { name: string; cabin: string | null }>();
  if (controlDb) {
    try {
      const docRows = await controlDb.execute<Record<string, unknown>>(
        sql`SELECT user_id, full_name, cabin FROM app.lookup_public_clinic_doctors(${clinicId}::uuid)`,
      );
      for (const d of docRows) {
        if (typeof d.user_id === 'string' && typeof d.full_name === 'string') {
          doctorMap.set(d.user_id, {
            name: d.full_name,
            cabin: typeof d.cabin === 'string' && d.cabin.trim() ? d.cabin.trim() : null,
          });
        }
      }
    } catch {
      // Older control DB or unit test without lookup_public_clinic_doctors falls back to device cabinLabel.
    }
  }

  const nowServingList: TvBoardNowServingItem[] = [];
  const nextTokens: TvBoardTokenItem[] = [];

  for (const row of queueRows) {
    const tokenNumber = Number(row.token_number);
    const displayName =
      showPatientName && typeof row.display_name === 'string' && row.display_name.trim()
        ? row.display_name.trim()
        : null;
    const rowDoctorId = typeof row.doctor_id === 'string' ? row.doctor_id : null;
    const doc = rowDoctorId ? doctorMap.get(rowDoctorId) : undefined;
    // The same number the front desk calls out and prints: A-02, not A-2.
    const token = `${tokenPrefix}-${String(tokenNumber).padStart(2, '0')}`;
    if (row.status === 'in_consult') {
      nowServingList.push({
        token,
        tokenNumber,
        displayName,
        doctorName: doc?.name ?? null,
        cabinLabel: doc?.cabin ?? cabinLabel,
      });
    } else if (row.status === 'waiting' && nextTokens.length < 5) {
      nextTokens.push({
        token,
        tokenNumber,
        displayName,
        ...(doc?.name ? { doctorName: doc.name } : {}),
        ...(doc?.cabin ? { cabinLabel: doc.cabin } : {}),
      });
    }
  }

  const scopedDoctor = scopedDoctorId ? doctorMap.get(scopedDoctorId) : undefined;
  const doctorDisplay =
    scopedDoctor?.name ?? (typeof dev.doctor_display === 'string' ? dev.doctor_display : null);

  return {
    clinicId,
    snapshot: {
      ok: true,
      deviceCode: String(dev.device_code),
      clinic: {
        name: String(dev.clinic_name ?? 'Clinic'),
        slug: clinicSlug,
        cabinLabel: scopedDoctor?.cabin ?? cabinLabel,
        doctorDisplay,
      },
      settings: {
        showPatientName,
        showQrFooter,
        qrCheckinPath:
          showQrFooter && qrCheckinEnabled && clinicSlug ? `/p/checkin/${clinicSlug}` : null,
        tokenPrefix,
      },
      nowServing: nowServingList[0] ?? null,
      nowServingList,
      nextTokens,
      updatedAt: new Date().toISOString(),
    },
  };
}

export async function resolveTvBoardWithDbs(
  dbs: NonNullable<ReturnType<C['get']>>,
  deviceCode: string,
): Promise<ResolvedTvBoard | null> {
  if (!DEVICE_CODE_RE.test(deviceCode)) return null;
  const clinicId = clinicIdFromDeviceCode(deviceCode);
  if (!clinicId) return null;
  try {
    const patientDb = await dbs.clinicDb.getClinicDb(clinicId);
    return await queryTvBoardState(dbs.control.db, patientDb, deviceCode);
  } catch (err) {
    if (err instanceof ClinicDbError && err.code === 'clinic_not_found') {
      return null;
    }
    throw err;
  }
}

async function resolveBoardState(
  c: C,
  deviceCode: string,
  opts: PublicTvRouteOptions,
): Promise<ResolvedTvBoard | null> {
  if (!DEVICE_CODE_RE.test(deviceCode)) return null;
  if (opts.lookupBoardState) {
    return opts.lookupBoardState(deviceCode);
  }
  return resolveTvBoardWithDbs(needDbs(c), deviceCode);
}

function handleError(c: C, err: unknown): Response {
  if (err instanceof DbNotConfiguredError) {
    return fail(c, 503, 'DB_NOT_CONFIGURED', err.message);
  }
  if (err instanceof TvDockDisabledError || sqlCodeOf(err) === '42501') {
    return fail(c, 403, 'DOCK_DISABLED', 'Waiting Room TV is not enabled for this clinic');
  }
  if (err instanceof ClinicDbError) {
    return fail(c, 403, 'DOCK_DISABLED', 'Waiting Room TV is not available for this clinic');
  }
  return c.json({ ok: false, code: 'INTERNAL_ERROR', error: 'Unexpected server error' }, 500);
}

function encodeSnapshotFrame(id: string, snapshot: TvBoardSnapshot): string {
  const safeId = id.replace(/[\r\n]/g, '') || '0';
  return `id: ${safeId}\nevent: board.snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`;
}

export function registerPublicTvRoutes<E extends { Variables: SettingsRouteVariables }>(
  app: Hono<E>,
  opts: PublicTvRouteOptions = {},
): void {
  const r = app as unknown as Hono<{ Variables: SettingsRouteVariables }>;

  r.get('/api/public/tv/:deviceCode', async (c) => {
    try {
      const deviceCode = c.req.param('deviceCode').trim().toLowerCase();
      const resolved = await resolveBoardState(c, deviceCode, opts);
      if (!resolved) {
        return fail(c, 404, 'DEVICE_NOT_FOUND', 'TV screen not found or revoked');
      }
      return c.json(resolved.snapshot, 200, { 'cache-control': 'no-store' });
    } catch (err) {
      return handleError(c, err);
    }
  });

  r.get('/api/public/tv/:deviceCode/stream', async (c) => {
    try {
      const deviceCode = c.req.param('deviceCode').trim().toLowerCase();
      const initial = await resolveBoardState(c, deviceCode, opts);
      if (!initial) {
        return fail(c, 404, 'DEVICE_NOT_FOUND', 'TV screen not found or revoked');
      }

      const lastEventId = c.req.header('last-event-id') ?? c.req.query('lastEventId') ?? null;
      const broker = opts.resolveRealtimeBroker ? await opts.resolveRealtimeBroker(c) : null;

      const encoder = new TextEncoder();
      const heartbeatMs = opts.sseHeartbeatMs ?? 15_000;
      const maxDurationMs = opts.sseMaxDurationMs ?? 25_000;
      const maxRefreshes = opts.sseMaxRefreshes ?? DEFAULT_MAX_SSE_REFRESHES;
      const sub = broker
        ? await broker.subscribe(initial.clinicId, {
            lastEventId,
            signal: c.req.raw.signal,
          })
        : null;

      let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
      let lifetimeTimer: ReturnType<typeof setTimeout> | undefined;
      let closed = false;
      let refreshes = 0;

      const cleanup = (): void => {
        if (closed) return;
        closed = true;
        if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer);
        if (lifetimeTimer !== undefined) clearTimeout(lifetimeTimer);
        sub?.close();
      };

      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('retry: 3000\n: connected\n\n'));
          controller.enqueue(encoder.encode(encodeSnapshotFrame('0', initial.snapshot)));

          if (heartbeatMs > 0) {
            heartbeatTimer = setInterval(() => {
              if (closed) return;
              try {
                controller.enqueue(encoder.encode(encodeSseComment('ping')));
              } catch {
                cleanup();
              }
            }, heartbeatMs);
          }

          if (maxDurationMs > 0) {
            lifetimeTimer = setTimeout(() => {
              cleanup();
              try {
                controller.close();
              } catch {
                // already closed
              }
            }, maxDurationMs);
          }

          if (sub) {
            void (async () => {
              try {
                for await (const msg of sub as AsyncIterable<RealtimeMessage>) {
                  if (closed) break;
                  if (!RELEVANT_EVENTS.has(msg.type)) continue;
                  refreshes += 1;
                  const fresh = opts.refreshBoardState
                    ? await opts.refreshBoardState(c, deviceCode)
                    : await resolveBoardState(c, deviceCode, opts);
                  if (!fresh) break;
                  controller.enqueue(encoder.encode(encodeSnapshotFrame(msg.id, fresh.snapshot)));
                  if (refreshes >= maxRefreshes) break;
                }
              } catch {
                // Close stream cleanly so EventSource reconnects
              } finally {
                if (!closed) {
                  cleanup();
                  try {
                    controller.close();
                  } catch {
                    // already closed
                  }
                }
              }
            })();
          }
        },
        cancel() {
          cleanup();
        },
      });

      return new Response(body, { status: 200, headers: SSE_HEADERS });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
