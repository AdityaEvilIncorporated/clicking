import { useState } from 'react';
import { Field, FilledButton, SelectField, WordAction } from '@clinic-os/ui';
import { Check } from '../../components/bits';
import type { AdminClinicDetail } from '../../lib/admin-api';
import { AgreementSection } from './AgreementSection';
import { DealEditor } from './DealEditor';

export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'paused' | 'cancelled';

export interface BillingTabProps {
  detail: AdminClinicDetail;
  /** Only a Super Admin opens the deal, because of its private notes. */
  canChange: boolean;
  subStatus: SubscriptionStatus;
  setSubStatus: (status: SubscriptionStatus) => void;
  saveSubscription: (override?: {
    status: SubscriptionStatus;
    grace_days?: number;
    notice_note?: string | null;
    send_notice?: boolean;
  }) => Promise<void>;
  onDealSaved: (message: string) => Promise<void>;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function istDay(value: string | Date): string {
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function previewCutoffDay(rawDays: string): string | null {
  const n = Number(rawDays);
  if (!Number.isInteger(n) || n < 1 || n > 90) return null;
  const today = istDay(new Date());
  const baseUtc = Date.parse(`${today}T00:00:00Z`);
  return new Date(baseUtc + n * DAY_MS).toISOString().slice(0, 10);
}

export function BillingTab({
  detail,
  canChange,
  subStatus,
  setSubStatus,
  saveSubscription,
  onDealSaved,
}: BillingTabProps) {
  /** The agreement is made from the saved deal, so it loads again after each save. */
  const [dealSaves, setDealSaves] = useState(0);
  const [confirmAction, setConfirmAction] = useState<'pause' | 'cancel' | null>(null);
  const [actionNote, setActionNote] = useState('');
  const [actionEmail, setActionEmail] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);

  const [graceDays, setGraceDays] = useState('7');
  const [noticeNote, setNoticeNote] = useState('');
  const [noticeEmail, setNoticeEmail] = useState(true);
  const [noticeBusy, setNoticeBusy] = useState(false);
  const [noticeError, setNoticeError] = useState<string | null>(null);

  const currentStatus = detail.subscription?.status ?? 'active';
  const currentEndsOn = detail.subscription?.ends_at ? istDay(detail.subscription.ends_at) : null;
  const cutoffPreview = previewCutoffDay(graceDays);

  async function runQuickAction(next: 'active' | 'paused' | 'cancelled') {
    setActionBusy(true);
    try {
      await saveSubscription({
        status: next,
        ...(next === 'active'
          ? { send_notice: false }
          : {
              notice_note: actionNote.trim() || null,
              send_notice: actionEmail,
            }),
      });
      setConfirmAction(null);
      setActionNote('');
    } finally {
      setActionBusy(false);
    }
  }

  async function submitDueNotice(e: React.FormEvent) {
    e.preventDefault();
    const n = Number(graceDays);
    if (!Number.isInteger(n) || n < 1 || n > 90) {
      setNoticeError('Enter whole days between 1 and 90.');
      return;
    }
    setNoticeError(null);
    setNoticeBusy(true);
    try {
      await saveSubscription({
        status: 'past_due',
        grace_days: n,
        notice_note: noticeNote.trim() || null,
        send_notice: noticeEmail,
      });
      setNoticeNote('');
    } finally {
      setNoticeBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <section aria-label="Status" className="flex flex-col gap-4 bg-soma-wash p-4">
        <div className="flex flex-wrap items-end gap-6">
          <SelectField
            label="Subscription status"
            value={subStatus}
            onChange={(e) => setSubStatus(e.target.value as SubscriptionStatus)}
          >
            <option value="active">Active</option>
            <option value="trialing">Trial</option>
            <option value="past_due">Past due</option>
            <option value="paused">Paused</option>
            <option value="cancelled">Cancelled</option>
          </SelectField>
          <WordAction onClick={() => void saveSubscription()}>Save Status</WordAction>
        </div>

        {(currentEndsOn || detail.subscription?.notice_sent_at) && (
          <p className="text-soma-sm text-soma-muted">
            {currentEndsOn ? `Access cutoff: end of ${currentEndsOn} (IST). ` : ''}
            {detail.subscription?.notice_sent_at
              ? `Notice recorded on ${istDay(detail.subscription.notice_sent_at)}. `
              : ''}
            {detail.subscription?.notice_note ? `Note: ${detail.subscription.notice_note}` : ''}
          </p>
        )}

        {canChange && (
          <div className="flex flex-wrap items-center gap-6 border-t border-soma-line pt-3">
            {(currentStatus === 'paused' ||
              currentStatus === 'cancelled' ||
              currentStatus === 'past_due') && (
              <WordAction disabled={actionBusy} onClick={() => void runQuickAction('active')}>
                Resume access
              </WordAction>
            )}
            {currentStatus !== 'paused' && (
              <WordAction
                disabled={actionBusy}
                onClick={() => setConfirmAction(confirmAction === 'pause' ? null : 'pause')}
              >
                Pause clinic
              </WordAction>
            )}
            {currentStatus !== 'cancelled' && (
              <WordAction
                disabled={actionBusy}
                onClick={() => setConfirmAction(confirmAction === 'cancel' ? null : 'cancel')}
              >
                Cancel clinic
              </WordAction>
            )}
          </div>
        )}

        {canChange && confirmAction && (
          <div className="flex flex-col gap-3 bg-soma-band p-4">
            <p className="font-medium text-soma-ink">
              {confirmAction === 'pause'
                ? 'Pause this clinic now? Staff cannot open clinical pages until resumed. Owner data export stays available.'
                : 'Cancel this clinic now? Access stops immediately. Owner data export stays available.'}
            </p>
            <Field
              label="Optional note for clinic owner"
              maxLength={240}
              value={actionNote}
              onChange={(e) => setActionNote(e.target.value)}
            />
            <Check
              checked={actionEmail}
              onChange={(checked) => setActionEmail(checked)}
              label="Email clinic owner"
            />
            <div className="flex flex-wrap items-center gap-6">
              <WordAction
                disabled={actionBusy}
                onClick={() =>
                  void runQuickAction(confirmAction === 'pause' ? 'paused' : 'cancelled')
                }
              >
                {confirmAction === 'pause' ? 'Confirm pause' : 'Confirm cancel'}
              </WordAction>
              <WordAction onClick={() => setConfirmAction(null)}>Keep as is</WordAction>
            </div>
          </div>
        )}
      </section>

      {canChange && (
        <form
          aria-label="Send due notice"
          onSubmit={(e) => void submitDueNotice(e)}
          className="flex flex-col gap-4 bg-soma-wash p-4"
        >
          <div>
            <h3 className="text-soma-base font-semibold text-soma-ink">Send due notice</h3>
            <p className="text-soma-sm text-soma-muted">
              Clinic keeps working during these days. Access stops automatically at the end of the
              last day (IST).
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-6">
            <Field
              label="Days before system stops"
              type="number"
              inputMode="numeric"
              min={1}
              max={90}
              className="w-56"
              value={graceDays}
              onChange={(e) => {
                setGraceDays(e.target.value);
                setNoticeError(null);
              }}
            />
            <Field
              label="Note for clinic owner (optional)"
              maxLength={240}
              className="min-w-[16rem] flex-1"
              value={noticeNote}
              onChange={(e) => setNoticeNote(e.target.value)}
            />
          </div>
          {cutoffPreview && (
            <p className="text-soma-sm text-soma-ink">
              Access stops at the end of <strong>{cutoffPreview}</strong> (IST).
            </p>
          )}
          {noticeError && <p className="text-soma-sm text-soma-danger">{noticeError}</p>}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <Check
              checked={noticeEmail}
              onChange={(checked) => setNoticeEmail(checked)}
              label="Email clinic owner"
            />
            <FilledButton type="submit" disabled={noticeBusy}>
              {noticeBusy ? 'Sending…' : 'Send due notice'}
            </FilledButton>
          </div>
        </form>
      )}

      {canChange && (
        <>
          <DealEditor
            detail={detail}
            onSaved={async (message) => {
              await onDealSaved(message);
              setDealSaves((n) => n + 1);
            }}
          />
          <AgreementSection key={dealSaves} clinicId={detail.clinic.id} />
        </>
      )}
    </div>
  );
}
