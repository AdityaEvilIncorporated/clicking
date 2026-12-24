import type { Language } from '@clinic-os/schemas';
import { FilledButton, MessageLine, SkeletonRows, WordAction } from '@clinic-os/ui';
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
import { ClinicBand, FOCUS, Offline, PAGE, TITLE } from '../shared/ui';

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
    signed: 'Signed by the doctor',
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
    errorTitle: 'Could not open the prescription',
    errorBody: 'Check your internet and try again.',
    retry: 'Try again',
    ratingHint: '1 is poor, 5 is good',
  },
  hi: {
    unlockTitle: 'प्रिस्क्रिप्शन खोलें',
    unlockSubtitle: 'अपने फ़ोन के अंतिम 4 अंक या जारी पिन दर्ज करें',
    clear: 'मिटाएं',
    open: 'खोलें',
    opening: 'जांच हो रही है…',
    signed: 'डॉक्टर के हस्ताक्षर सहित',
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
    errorTitle: 'प्रिस्क्रिप्शन नहीं खुल सका',
    errorBody: 'इंटरनेट जांचें और फिर कोशिश करें।',
    retry: 'फिर कोशिश करें',
    ratingHint: '1 यानी खराब, 5 यानी अच्छा',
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
  const clinicName = card?.clinic.name ?? meta?.clinicName ?? 'Soma';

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
      setPinError(t.errorBody);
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
    <div lang={language} className={PAGE}>
      <ClinicBand name={clinicName}>
        <select
          aria-label="Prescription language"
          value={language}
          onChange={(e) => setLanguage(e.target.value === 'hi' ? 'hi' : 'en')}
          className={`min-h-[44px] shrink-0 border-0 bg-transparent font-semibold md:min-h-[40px] ${FOCUS}`}
        >
          <option value="en">English</option>
          <option value="hi">हिन्दी</option>
        </select>
      </ClinicBand>
      <Offline language={language} />

      {metaState === 'loading' ? (
        <main className="flex-1 p-5">
          <SkeletonRows label={t.loading} />
        </main>
      ) : metaState === 'error' ? (
        <main className="flex flex-1 flex-col items-start gap-3 p-5">
          <h1 className={TITLE}>{t.errorTitle}</h1>
          <p role="alert">{t.errorBody}</p>
          <WordAction onClick={() => window.location.reload()}>{t.retry}</WordAction>
        </main>
      ) : metaState === 'not_found' ? (
        <main className="flex flex-1 flex-col gap-3 p-5">
          <h1 className={TITLE}>{t.notFoundTitle}</h1>
          <p>{t.notFoundBody}</p>
        </main>
      ) : expired && !card ? (
        <main className="flex flex-1 flex-col gap-3 p-5">
          <h1 className={TITLE}>{t.expiredTitle}</h1>
          <p>{t.expiredBody}</p>
        </main>
      ) : !card ? (
        /* Step 1: 4-digit PIN */
        <main className="flex flex-1 flex-col gap-4 p-5">
          <h1 className={TITLE}>{t.unlockTitle}</h1>
          <label htmlFor="rx-pin-input">{t.unlockSubtitle}</label>
          <input
            id="rx-pin-input"
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={4}
            value={pin}
            placeholder="0000"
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
            className="h-16 w-full border-0 border-b-2 border-soma-field bg-transparent text-center text-[32px] font-semibold tabular-nums tracking-[0.3em] placeholder:text-soma-muted focus:border-soma-pen focus:outline-none"
            autoComplete="one-time-code"
          />

          {isLocked ? (
            <MessageLine tone="danger" lead={t.lockedTitle}>
              {t.lockedBody}
            </MessageLine>
          ) : pinError ? (
            <MessageLine tone="danger" lead={pinError} />
          ) : null}

          <div className="grid grid-cols-3 bg-soma-wash tabular-nums">
            {KEYPAD_DIGITS.map((digit) => (
              <button
                key={digit}
                type="button"
                disabled={verifying || isLocked}
                onClick={() => appendDigit(digit)}
                className={`soma-press min-h-[52px] text-[22px] disabled:opacity-60 ${FOCUS}`}
              >
                {digit}
              </button>
            ))}
            <WordAction
              className="justify-center"
              disabled={verifying || isLocked || pin.length === 0}
              onClick={clearPin}
            >
              {t.clear}
            </WordAction>
            <button
              type="button"
              disabled={verifying || isLocked}
              onClick={() => appendDigit('0')}
              className={`soma-press min-h-[52px] text-[22px] disabled:opacity-60 ${FOCUS}`}
            >
              0
            </button>
          </div>
          <FilledButton
            className="min-h-[52px] w-full"
            busy={verifying}
            busyLabel={t.opening}
            disabled={isLocked || pin.length !== 4}
            onClick={() => void submitPin()}
          >
            {t.open}
          </FilledButton>
        </main>
      ) : (
        /* Step 2: the prescription, in one language */
        <main className="flex flex-1 flex-col gap-4 p-5">
          <section>
            <h1 className={TITLE}>{formatPatientSummary(card.patient, language)}</h1>
            <p className="tabular-nums">
              {[card.doctor.name, formatCardDate(card.approvedAt, language)]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <p className="text-soma-sm text-soma-muted">{t.signed}</p>
          </section>

          {card.rx.medications.map((med, idx) => {
            const title = med.brand ?? med.generic_salt ?? '';
            const schedule = parseScheduleSlots(med.frequency);
            const detailLine = formatMealAndDuration(med.instructions, med.duration, language);
            return (
              <article key={`${idx}-${title}`} className="border-t border-soma-field/40 pt-3">
                <h2 className="text-[20px] font-semibold">{`${idx + 1}. ${title}`}</h2>
                {med.brand && med.generic_salt ? (
                  <p className="text-soma-sm text-soma-muted">{med.generic_salt}</p>
                ) : null}

                {schedule.kind === 'slots' ? (
                  <div className="my-2 grid grid-cols-3 gap-3 tabular-nums">
                    {(['morning', 'afternoon', 'night'] as const).map((slot) => (
                      <span
                        key={slot}
                        className={
                          schedule[slot] === '0' ? 'text-soma-muted' : 'text-[19px] font-semibold'
                        }
                      >
                        {`${schedule[slot]} ${t[slot]}`}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="my-2 text-[19px] font-semibold">
                    {language === 'hi' ? schedule.hi : schedule.en}
                  </p>
                )}

                {detailLine ? <p>{detailLine}</p> : null}
              </article>
            );
          })}

          {card.rx.investigations.length > 0 ? (
            <section className="border-t border-soma-field/40 pt-3">
              <h2 className="text-soma-sm text-soma-muted">{t.testsHeading}</h2>
              <p>{card.rx.investigations.map((inv) => inv.name).join(', ')}</p>
            </section>
          ) : null}

          {card.rx.advice.length > 0 || card.rx.follow_up ? (
            <section className="border-t border-soma-field/40 pt-3">
              <h2 className="text-soma-sm text-soma-muted">{t.adviceHeading}</h2>
              {card.rx.advice.length > 0 ? (
                <p>{card.rx.advice.map((a) => a.text).join('. ')}</p>
              ) : null}
              {card.rx.follow_up?.after_days ? (
                <>
                  <p className="tabular-nums">
                    {t.followUpPrefix} {card.rx.follow_up.after_days}{' '}
                    {card.rx.follow_up.after_days === 1 ? t.dayUnit : t.daysUnit}
                    {card.rx.follow_up.condition ? ` · ${card.rx.follow_up.condition}` : ''}
                  </p>
                  <WordAction onClick={handleAddToCalendar}>{t.addToCalendar}</WordAction>
                </>
              ) : card.rx.follow_up?.condition ? (
                <p>{card.rx.follow_up.condition}</p>
              ) : null}
            </section>
          ) : null}

          {downloadError ? <MessageLine tone="danger" lead={downloadError} /> : null}

          <FilledButton
            className="min-h-[52px] w-full"
            busy={downloading}
            busyLabel={t.downloadingPdf}
            onClick={() => void handleDownloadPdf()}
          >
            {t.downloadPdf}
          </FilledButton>

          <section className="flex flex-wrap items-center justify-between gap-x-4">
            {rating ? (
              <p role="status">{t.feedbackThanks}</p>
            ) : (
              <>
                <span>
                  {t.feedbackPrompt}
                  <span className="block text-soma-sm text-soma-muted">{t.ratingHint}</span>
                </span>
                <span className="flex">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <WordAction
                      key={star}
                      className="min-w-[44px] justify-center"
                      aria-label={`${star} ${star === 1 ? 'star' : 'stars'}`}
                      onClick={() => setRating(star)}
                    >
                      {star}
                    </WordAction>
                  ))}
                </span>
              </>
            )}
          </section>
        </main>
      )}
    </div>
  );
}
