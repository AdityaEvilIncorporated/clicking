// Pure helpers for clinic subscription access state: active, due_notice, or blocked (T-156).
// Worker-safe (no node:*). Used by both @clinic-os/station/auth session reads and apps/api.

export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'paused' | 'cancelled';

export interface ClinicSubscriptionAccessRow {
  status: string | null;
  ends_at: string | Date | null;
  notice_sent_at: string | Date | null;
  notice_note: string | null;
}

export interface ClinicAccessState {
  kind: 'ok' | 'due_notice' | 'blocked';
  status: SubscriptionStatus | null;
  /** Reason when blocked. */
  reason?: 'paused' | 'cancelled' | 'past_due_expired' | 'agreement' | 'price' | 'payment';
  /** ISO timestamp when access stops (or stopped). */
  ends_at: string | null;
  /** YYYY-MM-DD in IST when access stops (or stopped). */
  ends_on: string | null;
  /** Whole days remaining in IST (>= 0) when a due notice is active. */
  days_left: number | null;
  notice_sent_at: string | null;
  notice_note: string | null;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function toIso(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Calendar day (YYYY-MM-DD) in Asia/Kolkata. */
export function istDayOf(value: string | Date | number): string {
  const ms =
    value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Whole IST calendar days from `now` until `endsAt` (clamped to >= 0). */
export function istDaysUntil(endsAt: string | Date, now: Date = new Date()): number {
  const todayStr = istDayOf(now);
  const endStr = istDayOf(endsAt);
  if (!todayStr || !endStr) return 0;
  const todayUtc = Date.parse(`${todayStr}T00:00:00Z`);
  const endUtc = Date.parse(`${endStr}T00:00:00Z`);
  const diff = Math.round((endUtc - todayUtc) / DAY_MS);
  return diff > 0 ? diff : 0;
}

/**
 * End-of-day IST timestamp (`23:59:59.999+05:30`) `days` calendar days after today (IST).
 * E.g. grace_days = 1 means tomorrow ends at 23:59:59.999 IST.
 */
export function istEndOfDayAfterDays(days: number, now: Date = new Date()): string {
  const todayStr = istDayOf(now);
  const baseUtc = Date.parse(`${todayStr}T00:00:00Z`);
  const targetDay = new Date(baseUtc + days * DAY_MS).toISOString().slice(0, 10);
  return new Date(`${targetDay}T23:59:59.999+05:30`).toISOString();
}

function asStatus(raw: string | null): SubscriptionStatus | null {
  if (
    raw === 'trialing' ||
    raw === 'active' ||
    raw === 'past_due' ||
    raw === 'paused' ||
    raw === 'cancelled'
  ) {
    return raw;
  }
  return null;
}

/**
 * Evaluates a clinic's latest subscription row into its live access state.
 * Note: `past_due` with `ends_at === null` stays `{ kind: 'ok' }` for compatibility with
 * existing subscription/deal rows that mark past_due without a cutoff date.
 */
export function evaluateClinicAccess(
  row: ClinicSubscriptionAccessRow | null | undefined,
  now: Date = new Date(),
): ClinicAccessState {
  if (!row || !row.status) {
    return {
      kind: 'ok',
      status: null,
      ends_at: null,
      ends_on: null,
      days_left: null,
      notice_sent_at: null,
      notice_note: null,
    };
  }
  const status = asStatus(row.status);
  const endsAtIso = toIso(row.ends_at);
  const endsMs = endsAtIso ? Date.parse(endsAtIso) : null;
  const endsOn = endsAtIso ? istDayOf(endsAtIso) : null;
  const noticeSentAt = toIso(row.notice_sent_at);
  const noticeNote = row.notice_note?.trim() || null;
  const nowMs = now.getTime();

  if (status === 'paused') {
    return {
      kind: 'blocked',
      status,
      reason: 'paused',
      ends_at: endsAtIso,
      ends_on: endsOn,
      days_left: 0,
      notice_sent_at: noticeSentAt,
      notice_note: noticeNote,
    };
  }

  if (status === 'cancelled') {
    if (endsAtIso === null || endsMs === null || endsMs <= nowMs) {
      return {
        kind: 'blocked',
        status,
        reason: 'cancelled',
        ends_at: endsAtIso,
        ends_on: endsOn,
        days_left: 0,
        notice_sent_at: noticeSentAt,
        notice_note: noticeNote,
      };
    }
    return {
      kind: 'due_notice',
      status,
      ends_at: endsAtIso,
      ends_on: endsOn,
      days_left: istDaysUntil(endsAtIso, now),
      notice_sent_at: noticeSentAt,
      notice_note: noticeNote,
    };
  }

  if (status === 'past_due' && endsAtIso !== null && endsMs !== null) {
    if (endsMs <= nowMs) {
      return {
        kind: 'blocked',
        status,
        reason: 'past_due_expired',
        ends_at: endsAtIso,
        ends_on: endsOn,
        days_left: 0,
        notice_sent_at: noticeSentAt,
        notice_note: noticeNote,
      };
    }
    return {
      kind: 'due_notice',
      status,
      ends_at: endsAtIso,
      ends_on: endsOn,
      days_left: istDaysUntil(endsAtIso, now),
      notice_sent_at: noticeSentAt,
      notice_note: noticeNote,
    };
  }

  return {
    kind: 'ok',
    status,
    ends_at: endsAtIso,
    ends_on: endsOn,
    days_left: null,
    notice_sent_at: noticeSentAt,
    notice_note: noticeNote,
  };
}

export function clinicBlockedMessage(access: ClinicAccessState): string {
  if (access.reason === 'paused') {
    return 'Access for this clinic is paused. Contact Soma support to resume.';
  }
  if (access.reason === 'cancelled') {
    return 'Access for this clinic has been cancelled. Contact Soma support for help.';
  }
  if (access.reason === 'price') {
    return 'This clinic is not open yet. AnAtom sets its price first, then its owner accepts the agreement.';
  }
  if (access.reason === 'payment') {
    return 'This clinic opens when AnAtom has received its first payment.';
  }
  if (access.reason === 'agreement') {
    return 'The clinic’s owner has to agree to the terms first.';
  }
  return 'Access for this clinic stopped after the payment due period ended. Contact Soma support to resume.';
}
