import type { Language } from '@clinic-os/schemas';
import { loadDevanagariFont } from '@clinic-os/ui';
import {
  AlertCircle,
  CalendarPlus,
  CheckCircle2,
  Download,
  Lock,
  Moon,
  Star,
  Sun,
  Sunrise,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  buildFollowUpIcs,
  formatCardDate,
  formatMealAndDuration,
  formatPatientSummary,
  parseScheduleSlots,
  type PatientRxCardData,
  type PublicRxMeta,
} from './format';

export interface PatientRxPageProps {
  token: string;
  /** Optional preloaded metadata (for SSR / tests). */
  initialMeta?: PublicRxMeta;
  /** Optional preloaded unlocked Rx card (for SSR / tests). */
  initialCard?: PatientRxCardData;
}

const STRINGS = {
  en: {
    unlockTitle: 'Unlock Prescription',
    unlockSubtitle: 'Enter last 4 digits of your phone or issued PIN',
    clear: 'Clear',
    open: 'Open',
    opening: 'Checking…',
    signed: 'Signed',
    morning: 'Morning',
    afternoon: 'Afternoon',
    night: 'Night',
    testsHeading: 'Investigations',
    adviceHeading: 'Advice & Follow-up',
    followUpPrefix: 'Review in',
    daysUnit: 'days',
    dayUnit: 'day',
    addToCalendar: 'Add Follow-up to Calendar',
    feedbackPrompt: 'How was your visit?',
    feedbackThanks: 'Thank you for your feedback',
    downloadPdf: 'Download Official PDF',
    downloadingPdf: 'Downloading PDF…',
    notFoundTitle: 'Prescription link not found',
    notFoundBody: 'Please check the link sent by your clinic or ask the front desk for a new one.',
    expiredTitle: 'Prescription link expired',
    expiredBody:
      'For your privacy, prescription links expire after 30 days. Please contact the clinic.',
    lockedTitle: 'PIN entry temporarily locked',
    lockedBody: 'Too many incorrect PIN attempts. Please try again in 15 minutes.',
    invalidPin: 'Incorrect PIN',
    attemptsLeft: (n: number) => `${n} ${n === 1 ? 'attempt' : 'attempts'} remaining`,
    pdfError: 'Could not download PDF. Please try again.',
    loading: 'Loading prescription…',
  },
  hi: {
    unlockTitle: 'प्रिस्क्रिप्शन खोलें',
    unlockSubtitle: 'अपने फ़ोन के अंतिम 4 अंक या जारी पिन दर्ज करें',
    clear: 'मिटाएं',
    open: 'खोलें',
    opening: 'जांच हो रही है…',
    signed: 'हस्ताक्षरित',
    morning: 'सुबह',
    afternoon: 'दोपहर',
    night: 'रात',
    testsHeading: 'सुझाई गई जांच',
    adviceHeading: 'सलाह और अगली जांच',
    followUpPrefix: 'पुनः दिखाएं:',
    daysUnit: 'दिन बाद',
    dayUnit: 'दिन बाद',
    addToCalendar: 'कैलेंडर में जोड़ें',
    feedbackPrompt: 'आपका अनुभव कैसा रहा?',
    feedbackThanks: 'आपकी प्रतिक्रिया के लिए धन्यवाद',
    downloadPdf: 'आधिकारिक PDF डाउनलोड करें',
    downloadingPdf: 'PDF डाउनलोड हो रहा है…',
    notFoundTitle: 'प्रिस्क्रिप्शन लिंक नहीं मिला',
    notFoundBody: 'कृपया क्लिनिक द्वारा भेजा गया लिंक जांचें या रिसेप्शन से नया लिंक मांगें।',
    expiredTitle: 'प्रिस्क्रिप्शन लिंक समाप्त हो गया',
    expiredBody: 'आपकी गोपनीयता के लिए लिंक 30 दिनों के बाद समाप्त हो जाता है। कृपया क्लिनिक से संपर्क करें।',
    lockedTitle: 'पिन अस्थायी रूप से लॉक है',
    lockedBody: 'कई बार गलत पिन दर्ज किया गया। कृपया 15 मिनट बाद पुनः प्रयास करें।',
    invalidPin: 'गलत पिन',
    attemptsLeft: (n: number) => `${n} प्रयास शेष`,
    pdfError: 'PDF डाउनलोड नहीं हो सका। कृपया पुनः प्रयास करें।',
    loading: 'प्रिस्क्रिप्शन लोड हो रहा है…',
  },
} as const;

const KEYPAD_DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

export function PatientRxPage({ token, initialMeta, initialCard }: PatientRxPageProps) {
  const [language, setLanguage] = useState<Language>(
    initialCard?.language ?? initialMeta?.language ?? 'en',
  );
  const [meta, setMeta] = useState<PublicRxMeta | null>(initialMeta ?? null);
  const [metaState, setMetaState] = useState<'loading' | 'ready' | 'not_found' | 'error'>(
    initialCard || initialMeta ? 'ready' : 'loading',
  );
  const [card, setCard] = useState<PatientRxCardData | null>(initialCard ?? null);
  const [verifiedPin, setVerifiedPin] = useState<string>('');

  const [pin, setPin] = useState<string>('');
  const [verifying, setVerifying] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [lockedUntil, setLockedUntil] = useState<string | null>(initialMeta?.lockedUntil ?? null);
  const [expired, setExpired] = useState<boolean>(initialMeta?.expired ?? false);

  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [rating, setRating] = useState<number | null>(null);

  const t = STRINGS[language];
  const fontClass = language === 'hi' ? 'font-devanagari' : 'font-body';

  useEffect(() => {
    if (language === 'hi') {
      void loadDevanagariFont();
    }
  }, [language]);

  useEffect(() => {
    if (initialCard || initialMeta) return;
    let cancelled = false;
    setMetaState('loading');
    fetch(`/api/public/rx/${encodeURIComponent(token)}/meta`, {
      headers: { accept: 'application/json' },
    })
      .then(async (res) => {
        if (cancelled) return;
        if (res.status === 404) {
          setMetaState('not_found');
          return;
        }
        const data = (await res.json()) as {
          ok?: boolean;
          clinicName?: string;
          expired?: boolean;
          lockedUntil?: string | null;
          language?: Language;
        };
        if (!res.ok || !data.ok) {
          setMetaState('error');
          return;
        }
        const loaded: PublicRxMeta = {
          clinicName: data.clinicName ?? 'Clinic',
          expired: Boolean(data.expired),
          lockedUntil: data.lockedUntil ?? null,
          language: data.language === 'hi' ? 'hi' : 'en',
        };
        setMeta(loaded);
        setExpired(loaded.expired);
        setLockedUntil(loaded.lockedUntil);
        setLanguage(loaded.language);
        setMetaState('ready');
      })
      .catch(() => {
        if (!cancelled) setMetaState('error');
      });
    return () => {
      cancelled = true;
    };
  }, [token, initialCard, initialMeta]);

  const isLocked = Boolean(lockedUntil && Date.parse(lockedUntil) > Date.now());
  const clinicName = card?.clinic.name ?? meta?.clinicName ?? 'Clinic OS';

  function handleLanguageChange(next: Language) {
    setLanguage(next);
    if (next === 'hi') {
      void loadDevanagariFont();
    }
  }

  function appendDigit(digit: string) {
    if (verifying || isLocked || expired) return;
    setPinError(null);
    setPin((prev) => (prev.length < 4 ? prev + digit : prev));
  }

  function clearPin() {
    setPinError(null);
    setPin('');
  }

  async function submitPin(overridePin?: string) {
    const candidate = overridePin ?? pin;
    if (!/^\d{4}$/.test(candidate) || verifying || isLocked || expired) return;
    setVerifying(true);
    setPinError(null);
    try {
      const res = await fetch(`/api/public/rx/${encodeURIComponent(token)}/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ pin: candidate }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        code?: string;
        attemptsRemaining?: number;
        lockedUntil?: string | null;
        prescription?: Omit<PatientRxCardData, 'pdfPath'>;
        pdfPath?: string;
      };
      if (res.status === 410 || data.code === 'TOKEN_EXPIRED') {
        setExpired(true);
        setPin('');
        return;
      }
      if (res.status === 429 || data.code === 'PIN_LOCKED') {
        setLockedUntil(data.lockedUntil ?? new Date(Date.now() + 15 * 60_000).toISOString());
        setPin('');
        setPinError(t.lockedBody);
        return;
      }
      if (!res.ok || !data.ok || !data.prescription) {
        const remaining =
          typeof data.attemptsRemaining === 'number'
            ? ` · ${t.attemptsLeft(data.attemptsRemaining)}`
            : '';
        setPinError(`${t.invalidPin}${remaining}`);
        setPin('');
        return;
      }
      setVerifiedPin(candidate);
      setCard({
        ...data.prescription,
        pdfPath: data.pdfPath ?? `/api/public/rx/${encodeURIComponent(token)}/pdf`,
      });
    } catch {
      setPinError(t.invalidPin);
    } finally {
      setVerifying(false);
    }
  }

  async function handleDownloadPdf() {
    if (!card || downloading) return;
    setDownloading(true);
    setDownloadError(null);
    try {
      const res = await fetch(card.pdfPath, {
        headers: verifiedPin ? { 'x-rx-pin': verifiedPin } : {},
      });
      if (!res.ok) {
        setDownloadError(t.pdfError);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `prescription-v${card.version}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      setDownloadError(t.pdfError);
    } finally {
      setDownloading(false);
    }
  }

  function handleAddToCalendar() {
    if (!card?.rx.follow_up?.after_days) return;
    const ics = buildFollowUpIcs({
      clinicName: card.clinic.name,
      doctorName: card.doctor.name,
      afterDays: card.rx.follow_up.after_days,
      issuedAt: card.approvedAt,
    });
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'clinic-follow-up.ics';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  return (
    <div
      className={`min-h-screen bg-light-background text-light-on-background ${fontClass} flex flex-col max-w-[390px] mx-auto sm:border-x sm:border-light-outline-variant`}
    >
      {/* Top Bar with Single-Language Selector */}
      <header className="h-[52px] bg-light-surface border-b border-light-outline-variant px-gutter-lg flex items-center justify-between sticky top-0 z-20">
        <span className="font-title text-title-md text-light-on-surface truncate pr-2">
          {clinicName}
        </span>
        <select
          aria-label="Prescription language"
          value={language}
          onChange={(e) => handleLanguageChange(e.target.value === 'hi' ? 'hi' : 'en')}
          className="min-h-[36px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-label text-label-sm text-light-on-surface"
        >
          <option value="en">English</option>
          <option value="hi">हिन्दी</option>
        </select>
      </header>

      {/* Loading / Error / Expired / Not-Found States */}
      {metaState === 'loading' ? (
        <main className="flex-1 p-gutter-xl flex items-center justify-center">
          <p className="text-body-md text-light-on-surface-variant">{t.loading}</p>
        </main>
      ) : metaState === 'not_found' || metaState === 'error' ? (
        <main className="flex-1 p-gutter-xl flex flex-col items-center justify-center text-center gap-gutter-md">
          <AlertCircle className="w-8 h-8 text-safety-red" aria-hidden="true" />
          <h1 className="font-headline text-headline-md text-light-on-surface">
            {t.notFoundTitle}
          </h1>
          <p className="text-body-sm text-light-on-surface-variant">{t.notFoundBody}</p>
        </main>
      ) : expired && !card ? (
        <main className="flex-1 p-gutter-xl flex flex-col items-center justify-center text-center gap-gutter-md">
          <Lock className="w-8 h-8 text-safety-amber" aria-hidden="true" />
          <h1 className="font-headline text-headline-md text-light-on-surface">{t.expiredTitle}</h1>
          <p className="text-body-sm text-light-on-surface-variant">{t.expiredBody}</p>
        </main>
      ) : !card ? (
        /* Step 1: 4-Digit PIN Gate */
        <main className="flex-1 p-gutter-xl flex flex-col justify-center gap-gutter-xl">
          <div className="text-center flex flex-col gap-gutter-xs">
            <h1 className="font-headline text-headline-md text-light-on-surface">
              {t.unlockTitle}
            </h1>
            <p className="text-body-sm text-light-on-surface-variant">{t.unlockSubtitle}</p>
          </div>

          {/* 4-digit visual boxes + accessible input */}
          <div className="flex flex-col gap-gutter-sm">
            <div className="grid grid-cols-4 gap-gutter-sm tabular-nums" aria-hidden="true">
              {[0, 1, 2, 3].map((idx) => {
                const digit = pin[idx] ?? '';
                const active = idx === pin.length && !isLocked;
                return (
                  <div
                    key={idx}
                    className={`h-14 rounded-lg border bg-light-surface flex items-center justify-center font-mono text-headline-md transition-colors duration-state-change ${
                      digit || active
                        ? 'border-light-primary text-light-on-surface'
                        : 'border-light-outline-variant text-light-on-surface-variant'
                    }`}
                  >
                    {digit}
                  </div>
                );
              })}
            </div>
            <label className="sr-only" htmlFor="rx-pin-input">
              {t.unlockSubtitle}
            </label>
            <input
              id="rx-pin-input"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={4}
              value={pin}
              disabled={verifying || isLocked}
              onChange={(e) => {
                const cleaned = e.target.value.replace(/\D/g, '').slice(0, 4);
                setPinError(null);
                setPin(cleaned);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && pin.length === 4) {
                  void submitPin();
                }
              }}
              className="sr-only"
              autoComplete="one-time-code"
            />
          </div>

          {isLocked ? (
            <div
              role="alert"
              className="rounded-xl bg-safety-red-bg text-on-safety-red-bg px-gutter-md py-gutter-sm text-body-sm flex items-start gap-gutter-sm"
            >
              <Lock className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
              <div>
                <p className="font-label text-label-sm">{t.lockedTitle}</p>
                <p>{t.lockedBody}</p>
              </div>
            </div>
          ) : pinError ? (
            <div
              role="alert"
              className="rounded-xl bg-safety-red-bg text-on-safety-red-bg px-gutter-md py-gutter-sm text-body-sm text-center"
            >
              {pinError}
            </div>
          ) : null}

          {/* 3x4 Tactile Keypad */}
          <div className="grid grid-cols-3 gap-gutter-sm tabular-nums">
            {KEYPAD_DIGITS.map((digit) => (
              <button
                key={digit}
                type="button"
                disabled={verifying || isLocked}
                onClick={() => appendDigit(digit)}
                className="min-h-[48px] rounded-lg bg-light-surface border border-light-outline-variant font-title text-title-md text-light-on-surface active:bg-light-surface-container disabled:opacity-50"
              >
                {digit}
              </button>
            ))}
            <button
              type="button"
              disabled={verifying || isLocked || pin.length === 0}
              onClick={clearPin}
              className="min-h-[48px] rounded-lg bg-light-surface-container font-label text-label-sm text-light-on-surface disabled:opacity-50"
            >
              {t.clear}
            </button>
            <button
              type="button"
              disabled={verifying || isLocked}
              onClick={() => appendDigit('0')}
              className="min-h-[48px] rounded-lg bg-light-surface border border-light-outline-variant font-title text-title-md text-light-on-surface active:bg-light-surface-container disabled:opacity-50"
            >
              0
            </button>
            <button
              type="button"
              disabled={verifying || isLocked || pin.length !== 4}
              onClick={() => void submitPin()}
              className="min-h-[48px] rounded-lg bg-light-primary hover:bg-clinical-teal-hover text-light-on-primary font-label text-label-lg disabled:opacity-50"
            >
              {verifying ? t.opening : t.open}
            </button>
          </div>
        </main>
      ) : (
        /* Step 2: Unlocked Patient Rx Card (Single-Language Clean Output) */
        <>
          <main className="flex-1 p-gutter-lg pb-gutter-xl flex flex-col gap-gutter-md">
            {/* Patient & Doctor Header */}
            <section className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-md flex items-center justify-between gap-gutter-sm">
              <div className="min-w-0">
                <h1 className="font-title text-title-md text-light-on-surface truncate">
                  {formatPatientSummary(card.patient, language)}
                </h1>
                <p className="text-body-sm text-light-on-surface-variant tabular-nums">
                  {[card.doctor.name, formatCardDate(card.approvedAt, language)]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <span className="shrink-0 px-gutter-sm py-gutter-xs rounded-full bg-safety-green-bg text-on-safety-green-bg font-label text-label-sm">
                {t.signed}
              </span>
            </section>

            {/* Medicine Cards */}
            {card.rx.medications.map((med, idx) => {
              const title = med.brand ?? med.generic_salt ?? '';
              const schedule = parseScheduleSlots(med.frequency);
              const detailLine = formatMealAndDuration(med.instructions, med.duration, language);
              return (
                <article
                  key={`${idx}-${title}`}
                  className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-md flex flex-col gap-gutter-sm"
                >
                  <div>
                    <h2 className="font-title text-title-md text-light-on-surface">
                      {`${idx + 1}. ${title}`}
                    </h2>
                    {med.brand && med.generic_salt ? (
                      <p className="text-body-sm text-light-on-surface-variant">
                        {med.generic_salt}
                      </p>
                    ) : null}
                  </div>

                  {schedule.kind === 'slots' ? (
                    <div className="grid grid-cols-3 gap-gutter-xs bg-light-surface-container-low rounded-lg p-gutter-sm text-center tabular-nums">
                      <div
                        className={`flex flex-col items-center gap-gutter-xs ${
                          schedule.morning === '0'
                            ? 'text-light-on-surface-variant opacity-60'
                            : 'text-light-on-surface'
                        }`}
                      >
                        <Sunrise
                          className={`w-5 h-5 ${
                            schedule.morning === '0'
                              ? 'text-light-on-surface-variant'
                              : 'text-safety-amber'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="font-label text-label-sm">
                          {schedule.morning === '0' ? '0' : `${schedule.morning} ${t.morning}`}
                        </span>
                      </div>

                      <div
                        className={`flex flex-col items-center gap-gutter-xs ${
                          schedule.afternoon === '0'
                            ? 'text-light-on-surface-variant opacity-60'
                            : 'text-light-on-surface'
                        }`}
                      >
                        <Sun
                          className={`w-5 h-5 ${
                            schedule.afternoon === '0'
                              ? 'text-light-on-surface-variant'
                              : 'text-safety-amber'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="font-label text-label-sm">
                          {schedule.afternoon === '0'
                            ? '0'
                            : `${schedule.afternoon} ${t.afternoon}`}
                        </span>
                      </div>

                      <div
                        className={`flex flex-col items-center gap-gutter-xs ${
                          schedule.night === '0'
                            ? 'text-light-on-surface-variant opacity-60'
                            : 'text-light-on-surface'
                        }`}
                      >
                        <Moon
                          className={`w-5 h-5 ${
                            schedule.night === '0'
                              ? 'text-light-on-surface-variant'
                              : 'text-ai-indigo'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="font-label text-label-sm">
                          {schedule.night === '0' ? '0' : `${schedule.night} ${t.night}`}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="bg-light-surface-container-low rounded-lg px-gutter-md py-gutter-sm font-label text-label-sm text-light-on-surface">
                      {language === 'hi' ? schedule.hi : schedule.en}
                    </div>
                  )}

                  {detailLine ? (
                    <p className="text-body-sm text-light-on-surface">{detailLine}</p>
                  ) : null}
                </article>
              );
            })}

            {/* Investigations / Tests */}
            {card.rx.investigations.length > 0 ? (
              <section className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-md flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  {t.testsHeading}
                </span>
                <p className="text-body-sm text-light-on-surface">
                  {card.rx.investigations.map((inv) => inv.name).join(', ')}
                </p>
              </section>
            ) : null}

            {/* Advice & Follow-up */}
            {card.rx.advice.length > 0 || card.rx.follow_up ? (
              <section className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-md flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  {t.adviceHeading}
                </span>
                {card.rx.advice.length > 0 ? (
                  <p className="text-body-sm text-light-on-surface">
                    {card.rx.advice.map((a) => a.text).join('. ')}
                  </p>
                ) : null}
                {card.rx.follow_up?.after_days ? (
                  <>
                    <p className="text-body-sm text-light-on-surface tabular-nums">
                      {t.followUpPrefix} {card.rx.follow_up.after_days}{' '}
                      {card.rx.follow_up.after_days === 1 ? t.dayUnit : t.daysUnit}
                      {card.rx.follow_up.condition ? ` · ${card.rx.follow_up.condition}` : ''}
                    </p>
                    <button
                      type="button"
                      onClick={handleAddToCalendar}
                      className="mt-gutter-xs self-start inline-flex items-center gap-1.5 min-h-[36px] font-label text-label-sm text-light-primary hover:underline"
                    >
                      <CalendarPlus className="w-4 h-4" aria-hidden="true" />
                      {t.addToCalendar}
                    </button>
                  </>
                ) : card.rx.follow_up?.condition ? (
                  <p className="text-body-sm text-light-on-surface">
                    {card.rx.follow_up.condition}
                  </p>
                ) : null}
              </section>
            ) : null}

            {/* 1-Tap 5-Star Feedback */}
            <section className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-md flex flex-wrap items-center justify-between gap-gutter-xs">
              {rating ? (
                <div className="flex items-center gap-gutter-xs text-safety-green font-label text-label-sm">
                  <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                  <span>{t.feedbackThanks}</span>
                </div>
              ) : (
                <>
                  <span className="font-label text-label-sm text-light-on-surface-variant whitespace-nowrap">
                    {t.feedbackPrompt}
                  </span>
                  <div className="flex items-center gap-0.5">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        key={star}
                        type="button"
                        aria-label={`${star} ${star === 1 ? 'star' : 'stars'}`}
                        onClick={() => setRating(star)}
                        className="min-w-[32px] min-h-[36px] flex items-center justify-center rounded-lg text-light-outline hover:text-safety-amber hover:bg-light-surface-container-low"
                      >
                        <Star className="w-5 h-5" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                </>
              )}
            </section>

            {downloadError ? (
              <p role="alert" className="text-body-sm text-safety-red text-center">
                {downloadError}
              </p>
            ) : null}
          </main>

          {/* Sticky Bottom Official PDF Download CTA */}
          <footer className="sticky bottom-0 w-full bg-light-surface border-t border-light-outline-variant p-gutter-md z-20">
            <button
              type="button"
              disabled={downloading}
              onClick={() => void handleDownloadPdf()}
              className="min-h-[44px] w-full rounded-lg bg-light-primary hover:bg-clinical-teal-hover text-light-on-primary font-label text-label-lg inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              {downloading ? t.downloadingPdf : t.downloadPdf}
            </button>
          </footer>
        </>
      )}
    </div>
  );
}
