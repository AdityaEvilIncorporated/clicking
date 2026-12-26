import {
  Choice,
  Field,
  FilledButton,
  MessageLine,
  OfflineMessage,
  SelectField,
  SkeletonRows,
  Table,
  Tabs,
  WordAction,
} from '@clinic-os/ui';
import { deliveryWords } from '@clinic-os/station/messaging/delivery';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  addDaysToIsoDate,
  buildReminderMessage,
  daysOverdue,
  formatShortDueDate,
  getReminderCopy,
  todayIstDate,
  type FollowupOutcome,
  type FollowupTrackingSummary,
  type QueueCounts,
  type QueueFilter,
  type ReminderLanguage,
  type ReminderQueueItem,
} from '../api/schemas';
import {
  createReminderItem,
  dispatchReminderItem,
  fetchClinicPatients,
  fetchReminderQueue,
  FollowupApiError,
  searchClinicPatients,
  updateReminderItem,
  type ClinicPatientOption,
} from './api-client';

export interface FollowupRemindersPageProps {
  clinicName?: string;
  initialItems?: ReminderQueueItem[];
  initialCounts?: QueueCounts;
  initialTracking?: FollowupTrackingSummary;
  initialFilter?: QueueFilter;
  initialLanguage?: ReminderLanguage;
  initialToday?: string;
  skipInitialFetch?: boolean;
  fetcher?: typeof fetch;
}

const linkWord =
  'inline-flex min-h-[44px] items-center whitespace-nowrap font-semibold text-soma-pen underline-offset-4 hover:text-soma-deep hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-soma-pen md:min-h-[40px]';

const EMPTY_COUNTS: QueueCounts = { due: 0, overdue: 0, upcoming: 0, sent: 0, skipped: 0, all: 0 };
const TAB_KEYS: readonly Exclude<QueueFilter, 'all'>[] = [
  'due',
  'overdue',
  'upcoming',
  'sent',
  'skipped',
];
const QUICK_DAYS = [3, 7, 14, 30] as const;
const QUICK_OUTCOMES: readonly FollowupOutcome[] = [
  'no_answer',
  'will_visit',
  'visited_elsewhere',
  'declined',
];

export default function FollowupRemindersPage({
  clinicName: givenName = 'Clinic',
  initialItems,
  initialCounts,
  initialTracking,
  initialFilter = 'due',
  initialLanguage = 'en',
  initialToday,
  skipInitialFetch = false,
  fetcher,
}: FollowupRemindersPageProps = {}) {
  const [clinicName, setClinicName] = useState(givenName);
  const [filter, setFilter] = useState<QueueFilter>(initialFilter);
  const [language, setLanguage] = useState<ReminderLanguage>(initialLanguage);
  const [today, setToday] = useState<string>(() => initialToday ?? todayIstDate());
  const [defaultDueDate, setDefaultDueDate] = useState<string>(() =>
    addDaysToIsoDate(initialToday ?? todayIstDate(), 7),
  );
  const [items, setItems] = useState<ReminderQueueItem[]>(initialItems ?? []);
  const [counts, setCounts] = useState<QueueCounts>(initialCounts ?? EMPTY_COUNTS);
  const [tracking, setTracking] = useState<FollowupTrackingSummary | null>(initialTracking ?? null);
  const [loading, setLoading] = useState<boolean>(!initialItems && !skipInitialFetch);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [rescheduleDrafts, setRescheduleDrafts] = useState<Record<string, string>>({});
  const [lastWaUrlById, setLastWaUrlById] = useState<Record<string, string>>({});

  // Manual schedule form state
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [patientSearch, setPatientSearch] = useState('');
  const [patients, setPatients] = useState<ClinicPatientOption[]>([]);
  const [newPatientId, setNewPatientId] = useState('');
  const [newDueDate, setNewDueDate] = useState(() =>
    addDaysToIsoDate(initialToday ?? todayIstDate(), 7),
  );
  const [newReason, setNewReason] = useState('');
  const [creating, setCreating] = useState(false);
  const searchSeq = useRef(0);
  const patientSeq = useRef(0);

  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? !navigator.onLine
      : false,
  );

  const copy = getReminderCopy(language);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Debounce queue search input to keep calls calm while typing.
  useEffect(() => {
    const t = setTimeout(() => setSearchQuery(searchInput.trim()), 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3200);
  }, []);

  const loadQueue = useCallback(
    async (targetFilter: QueueFilter, q: string) => {
      const seq = (searchSeq.current += 1);
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await fetchReminderQueue(targetFilter, {
          ...(q ? { q } : {}),
          ...(fetcher ? { fetcher } : {}),
        });
        if (seq !== searchSeq.current) return;
        setItems(res.items);
        setCounts(res.counts);
        setTracking(res.tracking ?? null);
        setToday(res.today);
        if (res.clinic_name) setClinicName(res.clinic_name);
        if (res.default_due_date) {
          setDefaultDueDate(res.default_due_date);
          setNewDueDate((prev) => (prev ? prev : (res.default_due_date ?? prev)));
        }
      } catch {
        if (seq !== searchSeq.current) return;
        setErrorMsg(
          language === 'hi' ? 'रिमाइंडर सूची लोड नहीं हो सकी।' : 'Unable to load follow-up queue.',
        );
      } finally {
        if (seq === searchSeq.current) setLoading(false);
      }
    },
    [fetcher, language],
  );

  useEffect(() => {
    if (skipInitialFetch) return;
    void loadQueue(filter, searchQuery);
  }, [filter, loadQueue, searchQuery, skipInitialFetch]);

  useEffect(() => {
    if (!scheduleOpen || skipInitialFetch) return;
    const seq = (patientSeq.current += 1);
    const trimmed = patientSearch.trim();
    const timer = setTimeout(() => {
      void (async () => {
        const list = trimmed
          ? await searchClinicPatients(trimmed, fetcher)
          : await fetchClinicPatients(fetcher);
        if (seq !== patientSeq.current) return;
        setPatients(list);
        setNewPatientId((prev) => (list.some((p) => p.id === prev) ? prev : (list[0]?.id ?? '')));
      })();
    }, 200);
    return () => clearTimeout(timer);
  }, [fetcher, patientSearch, scheduleOpen, skipInitialFetch]);

  const handleDispatch = async (item: ReminderQueueItem, mode: 'auto' | 'wa_me') => {
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      const res = await dispatchReminderItem(item.id, { mode, language }, fetcher);
      if (res.wa_me_url) {
        setLastWaUrlById((prev) => ({ ...prev, [item.id]: res.wa_me_url ?? '' }));
        if (typeof window !== 'undefined') {
          window.open(res.wa_me_url, '_blank', 'noopener,noreferrer');
        }
      }
      showToast(
        res.channel === 'meta_cloud'
          ? copy.queued
          : language === 'hi'
            ? 'व्हाट्सऐप लिंक तैयार है।'
            : 'WhatsApp link ready.',
      );
      if (!skipInitialFetch) await loadQueue(filter, searchQuery);
    } catch (err) {
      if (err instanceof FollowupApiError && err.code === 'whatsapp_consent_required') {
        setErrorMsg(copy.noConsentNote);
      } else if (err instanceof FollowupApiError && err.code === 'whatsapp_opted_out') {
        setErrorMsg(copy.optedOut);
      } else if (err instanceof FollowupApiError && err.code === 'may_have_arrived') {
        setErrorMsg(copy.mayHaveArrived);
      } else if (err instanceof FollowupApiError && err.code === 'meter_exhausted') {
        setErrorMsg(
          language === 'hi'
            ? 'इस माह की रिमाइंडर सीमा पूर्ण हो गई है।'
            : 'Monthly reminder limit reached.',
        );
      } else {
        setErrorMsg(language === 'hi' ? 'रिमाइंडर भेजा नहीं जा सका।' : 'Could not dispatch reminder.');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleStatusChange = async (item: ReminderQueueItem, status: 'completed' | 'dismissed') => {
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      await updateReminderItem(item.id, { status }, fetcher);
      showToast(
        language === 'hi'
          ? status === 'completed'
            ? 'रिमाइंडर पूर्ण चिह्नित किया गया।'
            : 'रिमाइंडर छोड़ा गया।'
          : status === 'completed'
            ? 'Marked as done.'
            : 'Reminder skipped.',
      );
      if (!skipInitialFetch) await loadQueue(filter, searchQuery);
    } catch {
      setErrorMsg(
        language === 'hi' ? 'स्थिति अपडेट नहीं हो सकी।' : 'Could not update reminder status.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleOutcome = async (item: ReminderQueueItem, outcome: FollowupOutcome) => {
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      await updateReminderItem(item.id, { outcome }, fetcher);
      showToast(copy.outcomeSaved);
      if (!skipInitialFetch) await loadQueue(filter, searchQuery);
    } catch {
      setErrorMsg(language === 'hi' ? 'परिणाम सहेजा नहीं जा सका।' : 'Could not save call outcome.');
    } finally {
      setBusyId(null);
    }
  };

  const handleReschedule = async (item: ReminderQueueItem) => {
    const nextDate = rescheduleDrafts[item.id];
    if (!nextDate || nextDate === item.due_date) return;
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      await updateReminderItem(item.id, { due_date: nextDate }, fetcher);
      setRescheduleDrafts((prev) =>
        Object.fromEntries(Object.entries(prev).filter(([k]) => k !== item.id)),
      );
      showToast(language === 'hi' ? 'तिथि अपडेट कर दी गई।' : 'Follow-up date updated.');
      if (!skipInitialFetch) await loadQueue(filter, searchQuery);
    } catch {
      setErrorMsg(language === 'hi' ? 'तिथि अपडेट नहीं हो सकी।' : 'Could not reschedule reminder.');
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPatientId) return;
    setCreating(true);
    setErrorMsg(null);
    try {
      await createReminderItem(
        {
          patient_id: newPatientId,
          due_date: newDueDate,
          language,
          channel: 'wa_me',
          ...(newReason.trim() ? { reason: newReason.trim() } : {}),
        },
        fetcher,
      );
      setScheduleOpen(false);
      setPatientSearch('');
      setNewReason('');
      setNewDueDate(defaultDueDate);
      showToast(language === 'hi' ? 'रिमाइंडर जोड़ दिया गया।' : 'Follow-up scheduled.');
      if (!skipInitialFetch) await loadQueue(filter, searchQuery);
    } catch {
      setErrorMsg(language === 'hi' ? 'रिमाइंडर नहीं जोड़ा जा सका।' : 'Could not schedule follow-up.');
    } finally {
      setCreating(false);
    }
  };

  const summary = tracking ?? {
    due_today: counts.due,
    overdue: counts.overdue ?? 0,
    awaiting_return: counts.sent,
    returned_30d: 0,
    total_due_30d: 0,
    return_rate_pct: null,
  };

  const table = loading ? (
    <SkeletonRows rows={4} label={copy.loading} />
  ) : items.length === 0 ? (
    errorMsg ? null : (
      <p className="py-3 text-soma-muted">{copy.empty}</p>
    )
  ) : (
    <Table<ReminderQueueItem>
      caption={copy.heading}
      minWidth={320}
      rows={items}
      rowKey={(item) => item.id}
      columns={[
        {
          id: 'patient',
          header: language === 'hi' ? 'रोगी' : 'Patient',
          cell: (item) => {
            const isOpen = item.status === 'pending' || item.status === 'sent';
            const lateDays = isOpen ? (item.days_overdue ?? daysOverdue(item.due_date, today)) : 0;
            const overdue = isOpen && lateDays > 0;
            const attempts = item.contact_attempts ?? 0;
            const returnedDate = item.returned_at ? item.returned_at.slice(0, 10) : null;
            return (
              <div data-reminder-row={item.id}>
                <a
                  href={`/patients/${encodeURIComponent(item.patient_id)}`}
                  className="block text-soma-lg font-semibold text-soma-pen underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-soma-pen"
                >
                  {item.patient_name}
                </a>
                <span className="block text-soma-sm text-soma-muted">
                  {item.patient_phone_masked}
                </span>
                <span className={`block ${overdue ? 'font-semibold text-soma-red' : ''}`}>
                  {formatShortDueDate(item.due_date, language)}
                  {overdue ? ` · ${copy.daysLate(lateDays)}` : ''}
                </span>
                {item.reason && (
                  <span className="block break-words text-soma-sm text-soma-ink">
                    {item.reason}
                  </span>
                )}
                {returnedDate && (
                  <span className="block text-soma-sm font-semibold text-soma-pen">
                    {copy.returnedOn(formatShortDueDate(returnedDate, language))}
                  </span>
                )}
                {(attempts > 0 || item.last_outcome) && (
                  <span className="block text-soma-sm text-soma-muted">
                    {[
                      attempts > 0 ? copy.attempts(attempts) : '',
                      item.last_outcome ? copy.outcomes[item.last_outcome] : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
                <span
                  className={`block text-soma-sm ${item.consent_granted ? 'text-soma-muted' : 'text-soma-amber'}`}
                >
                  {item.consent_granted ? copy.consentGranted : copy.consentMissing}
                </span>
              </div>
            );
          },
        },
        {
          id: 'message',
          header: copy.previewLabel,
          cell: (item) => {
            const isBusy = busyId === item.id;
            const isPending = item.status === 'pending';
            const isSent = item.status === 'sent';
            const isActionable = isPending || isSent;
            const draftDate = rescheduleDrafts[item.id] ?? item.due_date;
            const savedWaUrl = lastWaUrlById[item.id];
            return (
              <div className="flex flex-col gap-1">
                {/* Single-language, non-clinical preview (never includes internal reason or PHI) */}
                <p data-reminder-preview={item.id}>
                  {buildReminderMessage({ language, dueDate: item.due_date, clinicName })}
                </p>
                {item.delivery && (
                  <p
                    className={`text-soma-sm ${item.delivery.state === 'failed' ? 'text-soma-amber' : 'text-soma-muted'}`}
                  >
                    {`WhatsApp: ${deliveryWords(item.delivery, language)}`}
                  </p>
                )}
                {!item.consent_granted && isActionable && (
                  <p className="text-soma-sm text-soma-amber">{copy.noConsentNote}</p>
                )}
                <div className="flex flex-wrap items-end gap-x-5 gap-y-1">
                  {isActionable && (
                    <>
                      <WordAction
                        disabled={isBusy || (isPending && item.delivery?.state === 'waiting')}
                        onClick={() =>
                          void handleDispatch(
                            item,
                            isPending && item.consent_granted ? 'auto' : 'wa_me',
                          )
                        }
                      >
                        {isSent
                          ? copy.sendAgain
                          : item.consent_granted
                            ? copy.sendWhatsApp
                            : copy.generateWaMe}
                      </WordAction>
                      {(item.delivery ?? errorMsg) && isPending && item.consent_granted && (
                        <WordAction
                          disabled={isBusy}
                          onClick={() => void handleDispatch(item, 'wa_me')}
                        >
                          {copy.sendByHand}
                        </WordAction>
                      )}
                      <WordAction
                        disabled={isBusy}
                        onClick={() => void handleStatusChange(item, 'completed')}
                      >
                        {copy.markDone}
                      </WordAction>
                      <WordAction
                        disabled={isBusy}
                        onClick={() => void handleStatusChange(item, 'dismissed')}
                      >
                        {copy.dismiss}
                      </WordAction>
                      <Field
                        label={copy.reschedule}
                        aria-label={`${copy.reschedule} ${item.patient_name}`}
                        type="date"
                        value={draftDate}
                        onChange={(e) =>
                          setRescheduleDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                      />
                      {Boolean(draftDate) && draftDate !== item.due_date && (
                        <WordAction disabled={isBusy} onClick={() => void handleReschedule(item)}>
                          {copy.reschedule}
                        </WordAction>
                      )}
                    </>
                  )}
                  {savedWaUrl && (
                    <a
                      href={savedWaUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={linkWord}
                    >
                      {copy.generateWaMe}
                    </a>
                  )}
                </div>
                {isActionable && (
                  <div className="flex flex-wrap gap-x-4">
                    {QUICK_OUTCOMES.map((outcome) => (
                      <WordAction
                        key={outcome}
                        disabled={isBusy}
                        onClick={() => void handleOutcome(item, outcome)}
                        className="text-soma-sm font-normal text-soma-muted hover:text-soma-pen"
                      >
                        {copy.outcomes[outcome]}
                      </WordAction>
                    ))}
                  </div>
                )}
              </div>
            );
          },
        },
      ]}
    />
  );

  return (
    <section
      data-dock-page="followup-reminders"
      lang={language}
      className="flex flex-1 flex-col gap-4 bg-white p-3 font-soma text-soma-md text-soma-ink sm:p-5"
    >
      <OfflineMessage offline={isOffline} />

      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div className="min-w-0">
          <h1 className="font-soma-head text-soma-title">{copy.heading}</h1>
          <p className="text-soma-muted">{copy.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
          {/* Strictly single-language switcher */}
          <Choice<ReminderLanguage>
            label={language === 'hi' ? 'संदेश की भाषा' : 'Message language'}
            value={language}
            onChange={setLanguage}
            options={[
              { value: 'en', label: 'English' },
              { value: 'hi', label: 'हिन्दी' },
            ]}
          />
          <WordAction
            onClick={() => void loadQueue(filter, searchQuery)}
            disabled={skipInitialFetch || loading}
          >
            {language === 'hi' ? 'ताज़ा करें' : 'Refresh'}
          </WordAction>
          {scheduleOpen ? (
            <WordAction onClick={() => setScheduleOpen(false)}>
              {language === 'hi' ? 'बंद करें' : 'Close'}
            </WordAction>
          ) : (
            <FilledButton
              onClick={() => {
                setNewDueDate(defaultDueDate);
                setScheduleOpen(true);
              }}
            >
              {copy.newButton}
            </FilledButton>
          )}
        </div>
      </header>

      <div
        data-testid="followup-tracking-strip"
        className="grid grid-cols-2 gap-3 bg-soma-wash p-4 tabular-nums md:grid-cols-4"
      >
        <button
          type="button"
          onClick={() => setFilter('overdue')}
          className="flex min-w-0 flex-col items-start text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-soma-pen"
        >
          <span className="text-soma-sm text-soma-muted">{copy.summary.overdue}</span>
          <span
            className={`font-soma-head text-soma-title font-semibold ${summary.overdue > 0 ? 'text-soma-red' : ''}`}
          >
            {summary.overdue}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setFilter('due')}
          className="flex min-w-0 flex-col items-start text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-soma-pen"
        >
          <span className="text-soma-sm text-soma-muted">{copy.summary.dueToday}</span>
          <span className="font-soma-head text-soma-title font-semibold">{summary.due_today}</span>
        </button>
        <button
          type="button"
          onClick={() => setFilter('sent')}
          className="flex min-w-0 flex-col items-start text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-soma-pen"
        >
          <span className="text-soma-sm text-soma-muted">{copy.summary.awaitingReturn}</span>
          <span className="font-soma-head text-soma-title font-semibold">
            {summary.awaiting_return}
          </span>
        </button>
        <div className="flex min-w-0 flex-col items-start text-left">
          <span className="text-soma-sm text-soma-muted">{copy.summary.returnRate}</span>
          <span className="font-soma-head text-soma-title font-semibold text-soma-pen">
            {summary.return_rate_pct === null ? '—' : `${summary.return_rate_pct}%`}
          </span>
        </div>
      </div>

      {scheduleOpen && (
        <form
          onSubmit={(e) => void handleCreateManual(e)}
          className="soma-in flex flex-col gap-3 bg-soma-band p-4"
        >
          <div className="flex flex-wrap items-end gap-4">
            <Field
              label={copy.patientSearchLabel}
              type="search"
              autoComplete="off"
              value={patientSearch}
              onChange={(e) => setPatientSearch(e.target.value)}
              className="flex-[1_1_14rem]"
            />
            {patients.length > 0 ? (
              <SelectField
                label={language === 'hi' ? 'रोगी' : 'Patient'}
                required
                value={newPatientId}
                onChange={(e) => setNewPatientId(e.target.value)}
                className="flex-[1_1_16rem]"
              >
                {patients.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.full_name}
                  </option>
                ))}
              </SelectField>
            ) : (
              <Field
                label={language === 'hi' ? 'रोगी ID' : 'Patient ID'}
                required
                value={newPatientId}
                onChange={(e) => setNewPatientId(e.target.value)}
                className="flex-[1_1_16rem]"
              />
            )}
          </div>
          <div className="flex flex-wrap items-end gap-4">
            <Field
              label={language === 'hi' ? 'देय तिथि' : 'Due Date'}
              type="date"
              required
              value={newDueDate}
              onChange={(e) => setNewDueDate(e.target.value)}
            />
            <div className="flex flex-wrap gap-x-4">
              {QUICK_DAYS.map((days) => (
                <WordAction key={days} onClick={() => setNewDueDate(addDaysToIsoDate(today, days))}>
                  {language === 'hi' ? `+${days} दिन` : `+${days}d`}
                </WordAction>
              ))}
            </div>
            <Field
              label={copy.reasonLabel}
              placeholder={copy.reasonPlaceholder}
              maxLength={160}
              value={newReason}
              onChange={(e) => setNewReason(e.target.value)}
              className="flex-[1_1_16rem]"
            />
            <FilledButton
              type="submit"
              busy={creating}
              busyLabel={copy.loading}
              disabled={!newPatientId}
            >
              {copy.newButton}
            </FilledButton>
          </div>
        </form>
      )}

      <div className="flex flex-wrap items-end gap-4">
        <Field
          label={copy.searchLabel}
          type="search"
          autoComplete="off"
          placeholder={copy.searchPlaceholder}
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          className="w-full max-w-sm"
        />
      </div>

      {errorMsg && (
        <MessageLine tone="danger" lead={errorMsg}>
          {!skipInitialFetch && (
            <WordAction onClick={() => void loadQueue(filter, searchQuery)}>
              {language === 'hi' ? 'फिर कोशिश करें' : 'Try again'}
            </WordAction>
          )}
        </MessageLine>
      )}
      {toastMsg && <MessageLine lead={toastMsg} />}

      <Tabs<QueueFilter>
        label={copy.heading}
        // All queues stay in reach on a phone.
        className="[&_[role=tablist]]:flex-wrap"
        value={filter}
        onChange={setFilter}
        tabs={TAB_KEYS.map((key) => ({
          id: key,
          label: `${copy.tabs[key]} (${counts[key] ?? 0})`,
          content: table,
        }))}
      />
    </section>
  );
}
