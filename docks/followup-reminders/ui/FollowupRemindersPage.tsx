import { ClinicalToast, loadDevanagariFont, OfflineHairlineBar } from '@clinic-os/ui';
import {
  CalendarClock,
  Check,
  ExternalLink,
  MessageCircle,
  Plus,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  addDaysToIsoDate,
  buildReminderMessage,
  formatShortDueDate,
  getReminderCopy,
  todayIstDate,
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
  updateReminderItem,
  type ClinicPatientOption,
} from './api-client';

export interface FollowupRemindersPageProps {
  clinicName?: string;
  initialItems?: ReminderQueueItem[];
  initialCounts?: QueueCounts;
  initialFilter?: QueueFilter;
  initialLanguage?: ReminderLanguage;
  initialToday?: string;
  skipInitialFetch?: boolean;
  fetcher?: typeof fetch;
}

const EMPTY_COUNTS: QueueCounts = { due: 0, upcoming: 0, sent: 0, skipped: 0, all: 0 };
const TAB_KEYS: readonly Exclude<QueueFilter, 'all'>[] = ['due', 'upcoming', 'sent', 'skipped'];

export default function FollowupRemindersPage({
  clinicName = 'Clinic',
  initialItems,
  initialCounts,
  initialFilter = 'due',
  initialLanguage = 'en',
  initialToday,
  skipInitialFetch = false,
  fetcher,
}: FollowupRemindersPageProps = {}) {
  const [filter, setFilter] = useState<QueueFilter>(initialFilter);
  const [language, setLanguage] = useState<ReminderLanguage>(initialLanguage);
  const [today, setToday] = useState<string>(() => initialToday ?? todayIstDate());
  const [items, setItems] = useState<ReminderQueueItem[]>(initialItems ?? []);
  const [counts, setCounts] = useState<QueueCounts>(initialCounts ?? EMPTY_COUNTS);
  const [loading, setLoading] = useState<boolean>(!initialItems && !skipInitialFetch);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [rescheduleDrafts, setRescheduleDrafts] = useState<Record<string, string>>({});
  const [lastWaUrlById, setLastWaUrlById] = useState<Record<string, string>>({});

  // Manual schedule drawer state
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [patients, setPatients] = useState<ClinicPatientOption[]>([]);
  const [newPatientId, setNewPatientId] = useState('');
  const [newDueDate, setNewDueDate] = useState(() => addDaysToIsoDate(todayIstDate(), 7));
  const [creating, setCreating] = useState(false);

  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? !navigator.onLine
      : false,
  );

  const copy = getReminderCopy(language);

  useEffect(() => {
    if (language === 'hi' && typeof window !== 'undefined') {
      void loadDevanagariFont().catch(() => undefined);
    }
  }, [language]);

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

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3200);
  }, []);

  const loadQueue = useCallback(
    async (targetFilter: QueueFilter) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await fetchReminderQueue(targetFilter, fetcher ? { fetcher } : {});
        setItems(res.items);
        setCounts(res.counts);
        setToday(res.today);
      } catch {
        setErrorMsg(
          language === 'hi'
            ? 'रिमाइंडर सूची लोड नहीं हो सकी।'
            : 'Unable to load follow-up queue.',
        );
      } finally {
        setLoading(false);
      }
    },
    [fetcher, language],
  );

  useEffect(() => {
    if (skipInitialFetch) return;
    void loadQueue(filter);
  }, [filter, loadQueue, skipInitialFetch]);

  useEffect(() => {
    if (!scheduleOpen || patients.length > 0 || skipInitialFetch) return;
    let cancelled = false;
    void (async () => {
      const list = await fetchClinicPatients(fetcher);
      if (cancelled) return;
      setPatients(list);
      if (list[0]?.id) setNewPatientId((prev) => prev || list[0]?.id || '');
    })();
    return () => {
      cancelled = true;
    };
  }, [fetcher, patients.length, scheduleOpen, skipInitialFetch]);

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
        language === 'hi'
          ? res.channel === 'meta_cloud'
            ? 'रिमाइंडर व्हाट्सऐप पर भेज दिया गया।'
            : 'व्हाट्सऐप लिंक तैयार है।'
          : res.channel === 'meta_cloud'
            ? 'Reminder sent via WhatsApp.'
            : 'WhatsApp link ready.',
      );
      if (!skipInitialFetch) await loadQueue(filter);
    } catch (err) {
      if (err instanceof FollowupApiError && err.code === 'whatsapp_consent_required') {
        setErrorMsg(copy.noConsentNote);
      } else if (err instanceof FollowupApiError && err.code === 'meter_exhausted') {
        setErrorMsg(
          language === 'hi'
            ? 'इस माह की रिमाइंडर सीमा पूर्ण हो गई है।'
            : 'Monthly reminder limit reached.',
        );
      } else {
        setErrorMsg(
          language === 'hi'
            ? 'रिमाइंडर भेजा नहीं जा सका।'
            : 'Could not dispatch reminder.',
        );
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
      if (!skipInitialFetch) await loadQueue(filter);
    } catch {
      setErrorMsg(
        language === 'hi'
          ? 'स्थिति अपडेट नहीं हो सकी।'
          : 'Could not update reminder status.',
      );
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
      showToast(
        language === 'hi' ? 'तिथि अपडेट कर दी गई।' : 'Follow-up date updated.',
      );
      if (!skipInitialFetch) await loadQueue(filter);
    } catch {
      setErrorMsg(
        language === 'hi' ? 'तिथि अपडेट नहीं हो सकी।' : 'Could not reschedule reminder.',
      );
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
        },
        fetcher,
      );
      setScheduleOpen(false);
      showToast(language === 'hi' ? 'रिमाइंडर जोड़ दिया गया।' : 'Follow-up scheduled.');
      if (!skipInitialFetch) await loadQueue(filter);
    } catch {
      setErrorMsg(
        language === 'hi' ? 'रिमाइंडर नहीं जोड़ा जा सका।' : 'Could not schedule follow-up.',
      );
    } finally {
      setCreating(false);
    }
  };

  return (
    <section
      data-dock-page="followup-reminders"
      lang={language}
      className="min-h-full bg-light-background flex flex-col"
    >
      <OfflineHairlineBar offline={isOffline} />

      <div className="p-gutter-lg lg:p-gutter-xl max-w-6xl w-full mx-auto flex flex-col gap-gutter-lg">
        {/* Header */}
        <header className="flex flex-wrap items-start justify-between gap-gutter-md">
          <div className="flex items-start gap-gutter-sm">
            <div className="w-10 h-10 rounded-lg bg-clinical-teal/10 text-clinical-teal flex items-center justify-center shrink-0">
              <CalendarClock className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <h1 className="font-headline text-headline-lg text-light-on-surface">
                {copy.heading}
              </h1>
              <p className="font-body text-body-md text-light-on-surface-variant">
                {copy.subtitle}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-gutter-sm">
            {/* Strictly single-language switcher */}
            <div
              role="group"
              aria-label="Message language"
              className="inline-flex rounded-lg border border-light-outline-variant bg-light-surface p-0.5"
            >
              <button
                type="button"
                onClick={() => setLanguage('en')}
                aria-pressed={language === 'en'}
                className={`min-h-[32px] px-gutter-sm rounded-md font-label text-label-sm transition-colors duration-state-change ease-state-change ${
                  language === 'en'
                    ? 'bg-clinical-teal text-white'
                    : 'text-light-on-surface-variant hover:text-light-on-surface'
                }`}
              >
                English
              </button>
              <button
                type="button"
                onClick={() => setLanguage('hi')}
                aria-pressed={language === 'hi'}
                className={`min-h-[32px] px-gutter-sm rounded-md font-label text-label-sm transition-colors duration-state-change ease-state-change ${
                  language === 'hi'
                    ? 'bg-clinical-teal text-white'
                    : 'text-light-on-surface-variant hover:text-light-on-surface'
                }`}
              >
                हिन्दी
              </button>
            </div>

            <button
              type="button"
              onClick={() => void loadQueue(filter)}
              disabled={skipInitialFetch || loading}
              aria-label="Refresh queue"
              className="min-h-[36px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface hover:bg-light-surface-container text-light-on-surface-variant transition-colors duration-state-change ease-state-change inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => setScheduleOpen((v) => !v)}
              className="min-h-[36px] px-gutter-md rounded-lg bg-clinical-teal text-white font-label text-label-md hover:opacity-95 transition-opacity duration-state-change ease-state-change inline-flex items-center gap-1.5"
            >
              {scheduleOpen ? (
                <X className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Plus className="w-4 h-4" aria-hidden="true" />
              )}
              {copy.newButton}
            </button>
          </div>
        </header>

        {/* Manual schedule form */}
        {scheduleOpen && (
          <form
            onSubmit={(e) => void handleCreateManual(e)}
            className="rounded-xl border border-light-outline-variant bg-light-surface p-gutter-md grid grid-cols-1 sm:grid-cols-4 gap-gutter-sm items-end anim-surface-enter"
          >
            <label className="sm:col-span-2 flex flex-col gap-1">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                {language === 'hi' ? 'रोगी' : 'Patient'}
              </span>
              {patients.length > 0 ? (
                <select
                  required
                  value={newPatientId}
                  onChange={(e) => setNewPatientId(e.target.value)}
                  className="min-h-[38px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-sm"
                >
                  {patients.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.full_name}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  required
                  placeholder={language === 'hi' ? 'रोगी ID' : 'Patient UUID'}
                  value={newPatientId}
                  onChange={(e) => setNewPatientId(e.target.value)}
                  className="min-h-[38px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-mono text-body-sm"
                />
              )}
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                {language === 'hi' ? 'देय तिथि' : 'Due Date'}
              </span>
              <input
                type="date"
                required
                value={newDueDate}
                onChange={(e) => setNewDueDate(e.target.value)}
                className="min-h-[38px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-mono text-body-sm tabular-nums"
              />
            </label>

            <button
              type="submit"
              disabled={creating || !newPatientId}
              className="min-h-[38px] px-gutter-md rounded-lg bg-clinical-teal text-white font-label text-label-md disabled:opacity-50"
            >
              {creating ? copy.loading : copy.newButton}
            </button>
          </form>
        )}

        {/* Queue tabs */}
        <nav
          role="tablist"
          aria-label={copy.heading}
          className="flex flex-wrap items-center gap-gutter-xs border-b border-light-outline-variant pb-gutter-xs"
        >
          {TAB_KEYS.map((key) => {
            const active = filter === key;
            const count = counts[key];
            return (
              <button
                key={key}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setFilter(key)}
                className={`min-h-[36px] px-gutter-md rounded-lg font-label text-label-md inline-flex items-center gap-2 transition-colors duration-state-change ease-state-change ${
                  active
                    ? 'bg-clinical-teal/10 text-clinical-teal'
                    : 'text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface'
                }`}
              >
                <span>{copy.tabs[key]}</span>
                <span className="font-mono text-mono-sm tabular-nums px-1.5 py-0.5 rounded bg-light-surface border border-light-outline-variant">
                  {count}
                </span>
              </button>
            );
          })}
        </nav>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border border-safety-red/30 bg-safety-red-bg px-gutter-md py-gutter-sm font-body text-body-sm text-safety-red"
          >
            {errorMsg}
          </div>
        )}

        {/* Queue list */}
        <div className="rounded-xl border border-light-outline-variant bg-light-surface overflow-hidden">
          {loading ? (
            <div className="p-gutter-xl text-center font-body text-body-md text-light-on-surface-variant">
              {copy.loading}
            </div>
          ) : items.length === 0 ? (
            <div className="p-gutter-xl flex flex-col items-center justify-center gap-gutter-sm text-center">
              <CalendarClock className="w-8 h-8 text-light-outline" aria-hidden="true" />
              <p className="font-body text-body-md text-light-on-surface-variant">{copy.empty}</p>
            </div>
          ) : (
            <ul className="divide-y divide-light-outline-variant">
              {items.map((item) => {
                const isBusy = busyId === item.id;
                const preview = buildReminderMessage({
                  language,
                  dueDate: item.due_date,
                  clinicName,
                });
                const isPending = item.status === 'pending';
                const draftDate = rescheduleDrafts[item.id] ?? item.due_date;
                const savedWaUrl = lastWaUrlById[item.id];
                const overdue = isPending && item.due_date < today;

                return (
                  <li
                    key={item.id}
                    data-reminder-row={item.id}
                    className="p-gutter-md flex flex-col gap-gutter-sm"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                      <div className="flex flex-wrap items-center gap-gutter-sm min-w-0">
                        <span className="font-title text-title-md text-light-on-surface truncate">
                          {item.patient_name}
                        </span>
                        <span className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
                          {item.patient_phone_masked}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded font-mono text-mono-sm tabular-nums ${
                            overdue
                              ? 'bg-safety-red-bg text-safety-red'
                              : 'bg-light-surface-container text-light-on-surface-variant'
                          }`}
                        >
                          {formatShortDueDate(item.due_date, language)}
                          {overdue ? ` · ${copy.overdue}` : ''}
                        </span>
                        {item.consent_granted ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-clinical-teal/10 text-clinical-teal font-label text-label-sm">
                            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                            {copy.consentGranted}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-safety-amber-bg text-on-safety-amber-bg font-label text-label-sm">
                            <ShieldOff className="w-3.5 h-3.5" aria-hidden="true" />
                            {copy.consentMissing}
                          </span>
                        )}
                      </div>

                      {isPending && (
                        <div className="flex flex-wrap items-center gap-gutter-xs">
                          <input
                            type="date"
                            aria-label={`${copy.reschedule} ${item.patient_name}`}
                            value={draftDate}
                            onChange={(e) =>
                              setRescheduleDrafts((prev) => ({
                                ...prev,
                                [item.id]: e.target.value,
                              }))
                            }
                            className="min-h-[32px] px-2 rounded border border-light-outline-variant bg-light-surface font-mono text-mono-sm tabular-nums"
                          />
                          {draftDate !== item.due_date && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleReschedule(item)}
                              className="min-h-[32px] px-gutter-sm rounded border border-light-outline-variant bg-light-surface hover:bg-light-surface-container font-label text-label-sm text-light-on-surface"
                            >
                              {copy.reschedule}
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleDispatch(item, item.consent_granted ? 'auto' : 'wa_me')
                            }
                            className="min-h-[32px] px-gutter-sm rounded bg-clinical-teal text-white font-label text-label-sm inline-flex items-center gap-1.5 disabled:opacity-50"
                          >
                            <MessageCircle className="w-3.5 h-3.5" aria-hidden="true" />
                            {item.consent_granted ? copy.sendWhatsApp : copy.generateWaMe}
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleStatusChange(item, 'completed')}
                            className="min-h-[32px] px-gutter-sm rounded border border-light-outline-variant bg-light-surface hover:bg-light-surface-container font-label text-label-sm text-light-on-surface inline-flex items-center gap-1"
                          >
                            <Check className="w-3.5 h-3.5 text-clinical-teal" aria-hidden="true" />
                            {copy.markDone}
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleStatusChange(item, 'dismissed')}
                            className="min-h-[32px] px-gutter-sm rounded border border-light-outline-variant bg-light-surface hover:bg-light-surface-container font-label text-label-sm text-light-on-surface-variant"
                          >
                            {copy.dismiss}
                          </button>
                        </div>
                      )}

                      {savedWaUrl && (
                        <a
                          href={savedWaUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-[32px] px-gutter-sm rounded border border-clinical-teal/30 text-clinical-teal font-label text-label-sm inline-flex items-center gap-1"
                        >
                          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                          {copy.generateWaMe}
                        </a>
                      )}
                    </div>

                    {/* Single-language, non-clinical preview */}
                    <p
                      data-reminder-preview={item.id}
                      className="rounded-lg bg-light-surface-container-low px-gutter-sm py-2 font-body text-body-sm text-light-on-surface-variant"
                    >
                      {preview}
                    </p>
                    {!item.consent_granted && isPending && (
                      <p className="font-body text-body-sm text-on-safety-amber-bg">
                        {copy.noConsentNote}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      <ClinicalToast
        visible={toastMsg !== null}
        message={toastMsg ?? ''}
        onDismiss={() => setToastMsg(null)}
      />
    </section>
  );
}
