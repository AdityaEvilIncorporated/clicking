import { describe, expect, it } from 'vitest';
import {
  clinicBlockedMessage,
  evaluateClinicAccess,
  istDayOf,
  istDaysUntil,
  istEndOfDayAfterDays,
} from './access';

const NOW = new Date('2026-12-26T06:00:00.000Z'); // 2026-12-26 11:30 IST

describe('evaluateClinicAccess', () => {
  it('returns ok when no subscription row exists', () => {
    expect(evaluateClinicAccess(null, NOW)).toMatchObject({
      kind: 'ok',
      status: null,
      days_left: null,
    });
  });

  it('returns ok for active and trialing subscriptions', () => {
    expect(
      evaluateClinicAccess(
        { status: 'active', ends_at: null, notice_sent_at: null, notice_note: null },
        NOW,
      ),
    ).toMatchObject({ kind: 'ok', status: 'active', days_left: null });
    expect(
      evaluateClinicAccess(
        {
          status: 'trialing',
          ends_at: '2027-01-10T00:00:00Z',
          notice_sent_at: null,
          notice_note: null,
        },
        NOW,
      ),
    ).toMatchObject({ kind: 'ok', status: 'trialing', days_left: null });
  });

  it('keeps past_due without ends_at allowed for backwards compatibility', () => {
    expect(
      evaluateClinicAccess(
        { status: 'past_due', ends_at: null, notice_sent_at: null, notice_note: null },
        NOW,
      ),
    ).toMatchObject({ kind: 'ok', status: 'past_due', ends_at: null, days_left: null });
  });

  it('returns due_notice for past_due with future ends_at and blocks once expired', () => {
    const end = istEndOfDayAfterDays(5, NOW);
    const during = evaluateClinicAccess(
      {
        status: 'past_due',
        ends_at: end,
        notice_sent_at: NOW.toISOString(),
        notice_note: '  Please clear invoice #12  ',
      },
      NOW,
    );
    expect(during).toMatchObject({
      kind: 'due_notice',
      status: 'past_due',
      ends_on: '2026-12-31',
      days_left: 5,
      notice_note: 'Please clear invoice #12',
    });

    const after = evaluateClinicAccess(
      {
        status: 'past_due',
        ends_at: end,
        notice_sent_at: NOW.toISOString(),
        notice_note: 'Please clear invoice #12',
      },
      new Date(Date.parse(end) + 1000),
    );
    expect(after).toMatchObject({
      kind: 'blocked',
      status: 'past_due',
      reason: 'past_due_expired',
      days_left: 0,
    });
    expect(clinicBlockedMessage(after)).toContain('payment due period');
  });

  it('blocks paused immediately regardless of ends_at', () => {
    const state = evaluateClinicAccess(
      {
        status: 'paused',
        ends_at: '2027-06-01T00:00:00Z',
        notice_sent_at: NOW.toISOString(),
        notice_note: 'Paused on request',
      },
      NOW,
    );
    expect(state).toMatchObject({
      kind: 'blocked',
      status: 'paused',
      reason: 'paused',
      notice_note: 'Paused on request',
    });
    expect(clinicBlockedMessage(state)).toContain('paused');
  });

  it('blocks cancelled immediately without ends_at or after ends_at, due_notice before ends_at', () => {
    const immediate = evaluateClinicAccess(
      { status: 'cancelled', ends_at: null, notice_sent_at: null, notice_note: null },
      NOW,
    );
    expect(immediate).toMatchObject({ kind: 'blocked', status: 'cancelled', reason: 'cancelled' });
    expect(clinicBlockedMessage(immediate)).toContain('cancelled');

    const end = istEndOfDayAfterDays(3, NOW);
    const future = evaluateClinicAccess(
      { status: 'cancelled', ends_at: end, notice_sent_at: null, notice_note: null },
      NOW,
    );
    expect(future).toMatchObject({ kind: 'due_notice', status: 'cancelled', days_left: 3 });

    const past = evaluateClinicAccess(
      { status: 'cancelled', ends_at: end, notice_sent_at: null, notice_note: null },
      new Date(Date.parse(end) + 1000),
    );
    expect(past).toMatchObject({ kind: 'blocked', status: 'cancelled', reason: 'cancelled' });
  });

  it('handles IST day boundaries cleanly', () => {
    // 2026-12-26 20:00 UTC is already 2026-12-27 01:30 IST.
    const lateUtc = new Date('2026-12-26T20:00:00.000Z');
    expect(istDayOf(lateUtc)).toBe('2026-12-27');
    expect(istEndOfDayAfterDays(2, lateUtc)).toBe('2026-12-29T18:29:59.999Z');
    expect(istDaysUntil('2026-12-29T18:29:59.999Z', lateUtc)).toBe(2);
    expect(istDaysUntil('2026-12-26T00:00:00.000Z', lateUtc)).toBe(0);
  });
});
