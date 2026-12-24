import { useCallback, useState } from 'react';
import { Dialog, FilledButton, MessageLine, Table, WordAction } from '@clinic-os/ui';
import { Loaded } from '../../components/SomaPage';
import {
  getClinicAutopay,
  setAutopayStatus,
  type AdminAutopay,
  type AutopayCharge,
  type AutopayDifference,
  type AutopayTerms,
} from '../../lib/admin-api';
import { useLoad } from '../../lib/use-load';
import { AutopayDialog } from './AutopayDialog';
import { AUTOPAY_PERIOD_WORDS, CONNECTION_WORDS, dayWords, rupees } from './words';

const termsWords = (t: AutopayTerms) =>
  `${rupees(t.amount_paise)} ${AUTOPAY_PERIOD_WORDS[t.billing_period].toLowerCase()} from ${dayWords(t.first_charge_on)}` +
  `${t.ends_on ? ` until ${dayWords(t.ends_on)}` : ''}, at most ${rupees(t.max_paise)} per charge`;

const CHARGE_WORDS: Record<AutopayCharge['status'], string> = {
  planned: 'Being announced',
  scheduled: 'Announced',
  paid: 'Paid',
  failed: 'Failed',
  cancelled: 'Called off',
  skipped: 'Nothing was owed',
};
const REASON_WORDS: Record<string, string> = {
  low_balance: 'not enough money in the account',
  notice_not_sent: 'the clinic could not be told in time',
  approval_stopped: 'the clinic had stopped autopay',
  bank_declined: 'the bank said no',
  refused: 'the payment company said no',
};
const END_WORDS = {
  admin: 'You ended autopay',
  clinic: 'The clinic stopped autopay',
  finished: 'Autopay reached its end date',
} as const;

function differenceWords(d: AutopayDifference): string {
  const ours = rupees(d.ours_paise ?? 0);
  const theirs = rupees(d.theirs_paise ?? 0);
  return {
    approval_missing: 'The payment company does not know this approval.',
    paid_only_there: `The payment company took ${theirs}, and it is not in the list below.`,
    paid_only_here: `${ours} is in the list below, but the payment company did not take it.`,
    amount_differs: `We have ${ours}, the payment company has ${theirs}.`,
    unknown_charge: `The payment company has a charge of ${theirs} that Soma did not make.`,
  }[d.kind];
}

function statusWords(a: AdminAutopay): string {
  if (a.status === 'active') return 'On';
  return a.paused_by === 'clinic' ? 'Paused by the clinic in its UPI app' : 'Paused';
}

/** One clinic's autopay. The clinic approves it, and can stop it at any time. */
export function AutopaySection({
  clinicId,
  onChanged,
}: {
  clinicId: string;
  onChanged: () => void;
}) {
  const load = useCallback(() => getClinicAutopay(clinicId), [clinicId]);
  const { data, failed, reload } = useLoad(load);
  const [open, setOpen] = useState<'terms' | 'end' | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const finish = (text: string) => {
    setOpen(null);
    setMessage({ ok: true, text });
    void reload();
    onChanged();
  };
  const act = async (a: AdminAutopay, action: 'pause' | 'resume' | 'cancel') => {
    setBusy(true);
    try {
      const { confirmed } = await setAutopayStatus(clinicId, a.id, action);
      const done = {
        pause: 'Autopay is paused.',
        resume: 'Autopay is on again.',
        cancel: 'Ended.',
      };
      finish(
        confirmed
          ? done[action]
          : `${done[action]} The payment company has not confirmed it yet. Soma tries again every hour.`,
      );
    } catch (err) {
      setOpen(null);
      setMessage({ ok: false, text: err instanceof Error ? err.message : 'Nothing was changed' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Autopay" className="flex flex-col gap-3">
      <h2 className="text-soma-h2 font-semibold">Autopay</h2>
      {message && (
        <MessageLine
          tone={message.ok ? 'info' : 'danger'}
          lead={message.ok ? 'Done.' : 'Did not work.'}
        >
          {message.text}
        </MessageLine>
      )}
      <Loaded label="Loading autopay" data={data} failed={failed} onRetry={() => void reload()}>
        {({ connection, current, waiting, last_end, deal, charges, differences }) => {
          const ready = ['practice', 'test', 'live'].includes(connection);
          const other = current && !current.connected && ready;
          return (
            <>
              {connection !== 'live' && (
                <p className="text-soma-muted">
                  {CONNECTION_WORDS[connection]}
                  {connection === 'live_off' && ' Turn it on under All clinics.'}
                </p>
              )}
              {differences.length > 0 && (
                <MessageLine tone="warn" lead="Check this with the payment company.">
                  {differences.map(differenceWords).join(' ')}
                </MessageLine>
              )}
              {current && (
                <p>
                  <strong className="font-semibold">{statusWords(current)}.</strong>{' '}
                  {termsWords(current)}.
                  {other && (
                    <span className="block text-soma-amber">
                      It was made with another payment account, so nothing is charged. Send new
                      terms for approval.
                    </span>
                  )}
                </p>
              )}
              {waiting && (
                <p>
                  <strong className="font-semibold text-soma-amber">
                    Waiting for the clinic to approve.
                  </strong>{' '}
                  {termsWords(waiting)}. The owner finds it under Settings, Features and plan.
                </p>
              )}
              {!current && !waiting && (
                <p>
                  {last_end
                    ? `${END_WORDS[last_end.reason]} on ${dayWords(last_end.at.slice(0, 10))}.`
                    : 'This clinic has no autopay.'}
                </p>
              )}
              <div className="flex flex-wrap gap-x-6">
                {ready && (
                  <WordAction onClick={() => setOpen('terms')}>
                    {current ? 'Change' : waiting ? 'Send other terms' : 'Set up autopay'}
                  </WordAction>
                )}
                {current?.status === 'active' && (
                  <WordAction disabled={busy} onClick={() => void act(current, 'pause')}>
                    Pause
                  </WordAction>
                )}
                {current?.paused_by === 'admin' && (
                  <WordAction disabled={busy} onClick={() => void act(current, 'resume')}>
                    Resume
                  </WordAction>
                )}
                {waiting && (
                  <WordAction disabled={busy} onClick={() => void act(waiting, 'cancel')}>
                    Take back the new terms
                  </WordAction>
                )}
                {current && <WordAction onClick={() => setOpen('end')}>End autopay</WordAction>}
              </div>
              {charges.length > 0 && (
                <Table
                  caption="Autopay charges"
                  rows={charges}
                  rowKey={(x) => x.id}
                  columns={[
                    { id: 'on', header: 'Charge on', cell: (x) => dayWords(x.charge_on) },
                    { id: 'for', header: 'Period from', cell: (x) => dayWords(x.period_from) },
                    {
                      id: 'amount',
                      header: 'Amount',
                      cell: (x) => (x.status === 'skipped' ? '' : rupees(x.amount_paise)),
                    },
                    {
                      id: 'status',
                      header: 'Status',
                      cell: (x) => (
                        <span className={x.status === 'failed' ? 'text-soma-red' : undefined}>
                          {CHARGE_WORDS[x.status]}
                          {x.status === 'failed' &&
                            x.reason &&
                            REASON_WORDS[x.reason] &&
                            `: ${REASON_WORDS[x.reason]}`}
                        </span>
                      ),
                    },
                  ]}
                />
              )}
              {open === 'terms' && (
                <AutopayDialog
                  clinicId={clinicId}
                  current={current}
                  deal={deal}
                  onClose={() => setOpen(null)}
                  onDone={finish}
                />
              )}
              {open === 'end' && current && (
                <Dialog
                  open
                  title="End autopay"
                  onClose={() => setOpen(null)}
                  actions={
                    <>
                      <WordAction onClick={() => setOpen(null)}>Keep it</WordAction>
                      <FilledButton
                        busy={busy}
                        busyLabel="Ending"
                        onClick={() => void act(current, 'cancel')}
                      >
                        End autopay
                      </FilledButton>
                    </>
                  }
                >
                  <p>
                    Charges on their way are called off. To start again, the clinic must approve
                    again. The clinic stays switched on.
                  </p>
                </Dialog>
              )}
            </>
          );
        }}
      </Loaded>
    </section>
  );
}
