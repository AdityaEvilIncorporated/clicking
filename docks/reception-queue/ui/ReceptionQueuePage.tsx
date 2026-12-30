import { DockSlot, useDock } from '@clinic-os/dock-sdk/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Dialog,
  MessageLine,
  OfflineMessage,
  SelectField,
  SkeletonRows,
  Tabs,
  WordAction,
  comesFrom,
  whatsAppTab,
} from '@clinic-os/ui';
import {
  callNextEncounter,
  cancelEncounter,
  checkInPatient,
  createRxLink,
  fetchReceptionState,
  fetchRxPdf,
  markPrescriptionPrinted,
  reorderQueue,
  searchPatients,
  sendPrescriptionWhatsApp,
  skipEncounter,
  subscribeQueueStream,
  takePayment,
  type CheckInRequest,
  type TakePaymentRequest,
} from './api-client';
import { BillReceiptDialog } from './BillReceiptDialog';
import { NewTokenForm } from './NewTokenForm';
import { PaymentDialog } from './PaymentDialog';
import {
  canTakeFee,
  checkInNotice,
  paymentNotice,
  type CheckInNotice,
  type ChosenPayment,
} from './payment';
import { printPdf } from './print-pdf';
import { PrintList } from './PrintList';
import { QueueList } from './QueueList';
import {
  feeFor,
  formatToken,
  type PatientMatchDto,
  type QueueItemDto,
  type ReceptionStateDto,
} from './types';

export interface ReceptionQueuePageProps {
  initialState?: ReceptionStateDto;
  skipInitialFetch?: boolean;
}

const EMPTY_STATE: ReceptionStateDto = {
  settings: {
    default_fee_inr: 500,
    token_prefix: 'A',
    require_ambient_consent: true,
  },
  doctors: [],
  in_cabin: [],
  waiting: [],
  print_tray: [],
  stats: {
    total_waiting: 0,
    in_cabin_count: 0,
    avg_wait_minutes: 0,
  },
};

export function ReceptionQueueDesk({
  initialState,
  skipInitialFetch = false,
}: ReceptionQueuePageProps) {
  const [state, setState] = useState<ReceptionStateDto>(initialState ?? EMPTY_STATE);
  const [loading, setLoading] = useState<boolean>(!initialState && !skipInitialFetch);
  const [busy, setBusy] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [familyMatches, setFamilyMatches] = useState<PatientMatchDto[]>([]);
  const [selectedPatient, setSelectedPatient] = useState<PatientMatchDto | null>(null);
  const [notice, setNotice] = useState<CheckInNotice | null>(null);
  const [tab, setTab] = useState<'waiting' | 'print' | 'followups'>('waiting');
  const [doctorFilter, setDoctorFilter] = useState('all');
  /** A patient called in with no doctor chosen, in a clinic with several. */
  const [choosingFor, setChoosingFor] = useState<QueueItemDto | null>(null);
  /** The visit whose payment is being taken. */
  const [payingId, setPayingId] = useState<string | null>(null);
  /** The bill whose printable receipt is open. */
  const [receiptInvoiceId, setReceiptInvoiceId] = useState<string | null>(null);
  const searchSeq = useRef(0);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const qrDock = useDock('qr-checkin').enabled;
  const tvDock = useDock('tv-board').enabled;
  const followUpsDock = useDock('followup-reminders').enabled;
  const [followUpsDue, setFollowUpsDue] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? !navigator.onLine
      : false,
  );
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // A warning stays until it is closed or replaced; anything else goes by itself.
  const show = useCallback((next: CheckInNotice | null) => {
    clearTimeout(noticeTimer.current);
    setNotice(next);
    if (next?.tone === 'info' && !next.text.startsWith('Give back')) {
      noticeTimer.current = setTimeout(() => setNotice(null), next.invoiceId ? 12_000 : 4000);
    }
  }, []);
  const say = useCallback((lead: string) => show({ tone: 'info', lead, text: '' }), [show]);

  const refreshState = useCallback(async () => {
    try {
      const next = await fetchReceptionState();
      setState(next);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not load front desk queue');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (skipInitialFetch) return;
    void refreshState();
    return subscribeQueueStream(() => {
      void refreshState();
    });
  }, [refreshState, skipInitialFetch]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (!inField && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleSearchChange = (q: string) => {
    setSearchQuery(q);
    if (selectedPatient && q !== selectedPatient.phone) {
      setSelectedPatient(null);
    }
    const trimmed = q.trim();
    const seq = (searchSeq.current += 1);
    if (trimmed.length < 2) {
      setFamilyMatches([]);
      return;
    }
    void searchPatients(trimmed)
      .then((matches) => {
        // A slower, older search must not replace a newer one.
        if (seq === searchSeq.current) setFamilyMatches(matches);
      })
      .catch(() => undefined);
  };

  const tokenLabel = (n: number) => formatToken(n, state.settings.token_prefix);

  const handleCheckIn = async (payload: CheckInRequest, chosen: ChosenPayment) => {
    setBusy(true);
    show(null);
    try {
      const res = await checkInPatient(payload);
      // The new token goes from the button that gave it to its place in the queue.
      comesFrom(`token-${res.encounter_id}`, document.querySelector('[data-gives-token]'));
      searchSeq.current += 1;
      setSearchQuery('');
      setFamilyMatches([]);
      setSelectedPatient(null);
      await refreshState();
      show(checkInNotice(res, tokenLabel(res.token_number), chosen));
      return res;
    } finally {
      setBusy(false);
    }
  };

  const paying = [...state.waiting, ...state.in_cabin].find(
    (x) => x.encounter_id === payingId && canTakeFee(x),
  );

  /** A QR check-in was confirmed: ask for the fee next, as the form does for a walk-in. */
  const handleQueued = async (encounterId?: string) => {
    await refreshState();
    if (encounterId) setPayingId(encounterId);
  };

  const handlePayment = async (
    item: QueueItemDto,
    request: TakePaymentRequest,
    chosen: ChosenPayment,
  ) => {
    let reply;
    try {
      reply = await takePayment(item.encounter_id, request);
    } catch (err) {
      await refreshState();
      throw err;
    }
    setPayingId(null);
    await refreshState();
    show(paymentNotice(reply, tokenLabel(item.token_number), chosen));
  };

  /** Runs a queue or print action. A failure is said in words, never dropped. */
  /** `false` from the action: it is not done yet, because it asks for something first. */
  const attempt = async (action: () => Promise<unknown>, done?: string) => {
    try {
      const finished = (await action()) !== false;
      await refreshState();
      if (done && finished) say(done);
    } catch (err) {
      await refreshState();
      show({
        tone: 'warn',
        lead: 'That did not work.',
        text: err instanceof Error ? err.message : 'Try again.',
      });
    }
  };

  const handleCallNext = (item: QueueItemDto, doctorId?: string) =>
    attempt(
      async () => {
        try {
          await callNextEncounter(item.encounter_id, doctorId);
        } catch (err) {
          if (!(err instanceof Error) || err.message !== 'choose_doctor') throw err;
          setChoosingFor(item);
          return false;
        }
      },
      `Token ${tokenLabel(item.token_number)} called to the cabin.`,
    );
  const handleSkip = (item: QueueItemDto) =>
    attempt(
      () => skipEncounter(item.encounter_id),
      `Token ${tokenLabel(item.token_number)} skipped.`,
    );
  const handleCancel = (item: QueueItemDto) =>
    attempt(
      () => cancelEncounter(item.encounter_id),
      `Token ${tokenLabel(item.token_number)} cancelled.`,
    );
  const handleVitalsSaved = async (item: QueueItemDto) => {
    say(`Vitals saved for ${item.patient_name}.`);
    await refreshState();
  };
  const handleReorder = (orderedIds: string[]) => attempt(() => reorderQueue(orderedIds));

  /** Opens the print window with the stored PDF. Whether it printed is for the person to say. */
  const handlePrint = async (prescriptionId: string) => printPdf(await fetchRxPdf(prescriptionId));

  const handlePrinted = async (prescriptionId: string) => {
    await markPrescriptionPrinted(prescriptionId);
    await refreshState();
    say('Marked as printed.');
  };

  const handleWhatsApp = async (prescriptionId: string) => {
    const chat = whatsAppTab();
    try {
      const { whatsappUrl } = await createRxLink(prescriptionId);
      chat.open(whatsappUrl);
    } finally {
      chat.close();
    }
    await sendPrescriptionWhatsApp(prescriptionId);
    await refreshState();
    say('WhatsApp opened with the patient’s link.');
  };

  const frontDesk = state.front_desk !== false;
  const mine = (x: QueueItemDto) => doctorFilter === 'all' || x.doctor_id === doctorFilter;
  const waitingCount = state.waiting.filter(mine).length;
  const footerLink =
    'flex min-h-[44px] items-center font-semibold text-soma-pen underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-soma-pen md:min-h-[40px]';

  const actFailed = (err: unknown) =>
    show({
      tone: 'warn',
      lead: 'That did not work.',
      text: err instanceof Error ? err.message : 'Try again.',
    });

  return (
    <div
      data-dock-page="reception-queue"
      className="flex flex-1 flex-col font-soma text-soma-md text-soma-ink"
    >
      <div
        className={receiptInvoiceId ? 'flex flex-1 flex-col print:hidden' : 'flex flex-1 flex-col'}
      >
        <OfflineMessage offline={isOffline} />
        {errorMsg && (
          <MessageLine tone="danger" lead="The queue did not load.">
            {errorMsg} <WordAction onClick={() => void refreshState()}>Try again</WordAction>
          </MessageLine>
        )}
        {notice && (
          // On a wide screen it lies over the page: a message must not push the queue down.
          <MessageLine
            tone={notice.tone}
            lead={notice.lead}
            className="lg:fixed lg:bottom-3 lg:right-5 lg:z-20 lg:max-w-xl lg:px-5 [&.bg-soma-wash]:bg-soma-band"
          >
            {notice.text}{' '}
            {notice.invoiceId && (
              <WordAction onClick={() => setReceiptInvoiceId(notice.invoiceId ?? null)}>
                Print bill
              </WordAction>
            )}{' '}
            {notice.tone === 'warn' && <WordAction onClick={() => show(null)}>OK</WordAction>}
          </MessageLine>
        )}

        {loading ? (
          <div className="p-5">
            <SkeletonRows rows={5} label="Loading the front desk" />
          </div>
        ) : (
          <div className="flex flex-1 flex-col lg:flex-row">
            {frontDesk && (
              <NewTokenForm
                searchInputRef={searchInputRef}
                doctors={state.doctors}
                defaultFeeInr={state.settings.default_fee_inr}
                takesSplit={state.takes_split ?? false}
                billingGst={state.billing_gst ?? null}
                searchQuery={searchQuery}
                familyMatches={familyMatches}
                selectedPatient={selectedPatient}
                busy={busy}
                offline={isOffline}
                onSearchChange={handleSearchChange}
                onSelectFamilyMember={(p) => {
                  setSelectedPatient(p);
                  setSearchQuery(p.phone);
                }}
                onAddNewMember={() => setSelectedPatient(null)}
                onSubmitCheckIn={handleCheckIn}
              />
            )}

            <section
              aria-label="Live queue"
              className="flex min-w-0 flex-1 flex-col gap-3 p-5 min-[1400px]:px-7"
            >
              <Tabs
                label="Front desk lists"
                value={tab}
                onChange={setTab}
                aside={
                  tab === 'waiting' && state.doctors.length > 1 ? (
                    <SelectField
                      label="Show"
                      value={doctorFilter}
                      onChange={(e) => setDoctorFilter(e.target.value)}
                      className="[&>label]:sr-only [&>select]:border-b-0 [&>select]:font-semibold"
                    >
                      <option value="all">All doctors</option>
                      {state.doctors.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </SelectField>
                  ) : null
                }
                tabs={[
                  {
                    id: 'waiting',
                    label: `${waitingCount} waiting`,
                    content: (
                      <div className="flex flex-col gap-2">
                        {frontDesk && (
                          <DockSlot
                            name="reception.waiting"
                            props={{ onQueued: (id?: string) => void handleQueued(id) }}
                          />
                        )}
                        <QueueList
                          frontDesk={frontDesk}
                          doctors={state.doctors}
                          doctorFilter={doctorFilter}
                          inCabin={state.in_cabin}
                          waiting={state.waiting}
                          tokenPrefix={state.settings.token_prefix}
                          onCallNext={handleCallNext}
                          onTakePayment={(item) => setPayingId(item.encounter_id)}
                          onPrintBill={(id) => setReceiptInvoiceId(id)}
                          onSkip={handleSkip}
                          onCancel={handleCancel}
                          onReorder={handleReorder}
                          onVitalsSaved={handleVitalsSaved}
                        />
                      </div>
                    ),
                  },
                  {
                    id: 'print',
                    label: `${state.print_tray.length} to print`,
                    content: (
                      <PrintList
                        items={state.print_tray}
                        onPrint={handlePrint}
                        onPrinted={(id) => handlePrinted(id).catch(actFailed)}
                        onWhatsApp={handleWhatsApp}
                      />
                    ),
                  },
                  ...(followUpsDock
                    ? [
                        {
                          id: 'followups' as const,
                          label:
                            followUpsDue === null
                              ? 'Follow-ups'
                              : `${followUpsDue} follow-up${followUpsDue === 1 ? '' : 's'}`,
                          content: (
                            <DockSlot
                              name="reception.side-panel"
                              props={{ onDueCount: setFollowUpsDue }}
                            />
                          ),
                        },
                      ]
                    : []),
                ]}
              />
              {/* Only the number for the tab. The list loads when the tab is opened. */}
              {followUpsDock && tab !== 'followups' && (
                <div hidden>
                  <DockSlot
                    name="reception.side-panel"
                    props={{ onDueCount: setFollowUpsDue, countOnly: true }}
                  />
                </div>
              )}

              <div className="mt-auto flex flex-wrap gap-x-6 pt-6">
                <DockSlot name="reception.toolbar" />
                {qrDock && frontDesk && (
                  <a href="/qr-checkin" className={footerLink}>
                    Self check-in QR
                  </a>
                )}
                {tvDock && (
                  <a href="/tv-board" className={footerLink}>
                    Waiting room TV
                  </a>
                )}
                {state.waiting.length > 0 && (
                  <span className="ml-auto flex min-h-[44px] items-center text-soma-muted md:min-h-[40px]">
                    Average wait {state.stats.avg_wait_minutes} min
                  </span>
                )}
              </div>
            </section>
          </div>
        )}
      </div>
      {paying && (
        <PaymentDialog
          key={paying.encounter_id}
          item={paying}
          token={tokenLabel(paying.token_number)}
          defaultFeeInr={feeFor(state.doctors, paying.doctor_id, state.settings.default_fee_inr)}
          takesSplit={state.takes_split ?? false}
          billingGst={state.billing_gst ?? null}
          offline={isOffline}
          onClose={() => setPayingId(null)}
          onSave={(request, chosen) => handlePayment(paying, request, chosen)}
        />
      )}
      {receiptInvoiceId && (
        <BillReceiptDialog invoiceId={receiptInvoiceId} onClose={() => setReceiptInvoiceId(null)} />
      )}
      <Dialog
        open={choosingFor !== null}
        title="Which doctor sees them?"
        onClose={() => setChoosingFor(null)}
        actions={<WordAction onClick={() => setChoosingFor(null)}>Not now</WordAction>}
      >
        <p>{choosingFor?.patient_name}</p>
        <div className="flex flex-col items-start">
          {state.doctors.map((d) => (
            <WordAction
              key={d.id}
              onClick={() => {
                if (choosingFor) void handleCallNext(choosingFor, d.id);
                setChoosingFor(null);
              }}
            >
              {d.name}
            </WordAction>
          ))}
        </div>
      </Dialog>
    </div>
  );
}

export default function ReceptionQueuePage() {
  return <ReceptionQueueDesk />;
}
