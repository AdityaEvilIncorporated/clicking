import { CONSENT_NOTICES, CONSENT_NOTICE_VERSION, type Language } from '@clinic-os/schemas';
import { Field, FilledButton, MessageLine, SelectField, WordAction } from '@clinic-os/ui';
import { useEffect, useState, type FormEvent } from 'react';
import { ClinicBand, LanguageWords, Offline, PAGE, TITLE, Word } from '../shared/ui';
import {
  CHECKIN_COPY,
  formatClinicNameFromCheckinSlug,
  isValidMobileInput,
  translateSymptomChip,
  type CheckInClinicMeta,
  type IssuedTokenResult,
} from './format';

import { isToday, keepNumbers, readKeptNumbers, type KeptNumber } from './kept-numbers';

/** The first name is shown right after the check-in, and never kept. */
type ShownNumber = KeptNumber & { displayName?: string };

export interface QrCheckInPageProps {
  slug: string;
  /** Optional preloaded clinic metadata for SSR / unit tests. */
  initialMeta?: CheckInClinicMeta;
  /** Optional initial language override for SSR / unit tests. */
  initialLanguage?: Language;
  /** Optional preloaded issued token card for SSR / unit tests. */
  initialToken?: IssuedTokenResult;
}

export function QrCheckInPage({
  slug,
  initialMeta,
  initialLanguage = 'en',
  initialToken,
}: QrCheckInPageProps) {
  const [language, setLanguage] = useState<Language>(initialLanguage);
  const [meta, setMeta] = useState<CheckInClinicMeta | null>(initialMeta ?? null);
  const [unavailable, setUnavailable] = useState(false);

  const [phone, setPhone] = useState('');
  const [fullName, setFullName] = useState('');
  const [ageText, setAgeText] = useState('');
  const [sex, setSex] = useState<'' | 'male' | 'female' | 'other'>('');

  const [symptomChip, setSymptomChip] = useState<string | null>(null);
  // Consent boxes start empty: a tick must be the visitor's own act.
  const [consentWhatsapp, setConsentWhatsapp] = useState(false);
  const [consentAmbient, setConsentAmbient] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The numbers this phone was given today. While there are any, the page opens on them.
  const [numbers, setNumbers] = useState<ShownNumber[]>(() =>
    initialToken ? [{ ...initialToken, at: Date.now() }] : readKeptNumbers(slug),
  );
  const [adding, setAdding] = useState(false);
  /** The wait told at check-in. It is only true then, so a page opened later doesn't show it. */
  const [waitMinutes, setWaitMinutes] = useState(initialToken?.estimatedWaitMinutes ?? null);

  const copy = CHECKIN_COPY[language];
  const clinicDisplayName = meta?.name ?? formatClinicNameFromCheckinSlug(slug);
  const symptomChips = meta?.symptomChips ?? ['Fever', 'Cough / Cold', 'Follow-up'];

  useEffect(() => {
    if (initialMeta) return;
    let active = true;
    void (async () => {
      try {
        const res = await fetch(`/api/public/checkin/${encodeURIComponent(slug)}/info`);
        if (!active) return;
        if (!res.ok) {
          setUnavailable(true);
          return;
        }
        const body = (await res.json()) as {
          clinic?: { name?: string; slug?: string; city?: string | null; state?: string | null };
          tokenPrefix?: string;
          symptomChips?: string[];
        };
        setMeta({
          name: body.clinic?.name ?? formatClinicNameFromCheckinSlug(slug),
          slug: body.clinic?.slug ?? slug,
          city: body.clinic?.city ?? null,
          state: body.clinic?.state ?? null,
          tokenPrefix: body.tokenPrefix ?? 'A',
          symptomChips:
            Array.isArray(body.symptomChips) && body.symptomChips.length > 0
              ? body.symptomChips
              : ['Fever', 'Cough / Cold', 'Follow-up'],
        });
      } catch {
        // Offline/dev preview fallback keeps static clinic heading
      }
    })();
    return () => {
      active = false;
    };
  }, [slug, initialMeta]);

  // A page left open overnight must not show yesterday's number.
  useEffect(() => {
    if (initialToken) return;
    const onShow = () => setNumbers((shown) => shown.filter((n) => isToday(n.at)));
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [slug, initialToken]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!isValidMobileInput(phone)) {
      setError(copy.invalidPhoneError);
      return;
    }
    if (!fullName.trim()) {
      setError(copy.missingNameError);
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const parsedAge = ageText.trim() ? Number.parseInt(ageText.trim(), 10) : null;
      const res = await fetch(`/api/public/checkin/${encodeURIComponent(slug)}/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          phone,
          fullName: fullName.trim(),
          ageYears: Number.isInteger(parsedAge) ? parsedAge : null,
          sex: sex || null,
          symptomChip,
          consentWhatsapp,
          consentAmbient,
          language,
          noticeVersion: CONSENT_NOTICE_VERSION,
        }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        setError(errBody.error ?? copy.unavailableBody);
        return;
      }
      const body = (await res.json()) as Omit<IssuedTokenResult, 'displayName'>;
      const next = [
        ...numbers,
        { token: body.token, displayName: fullName.trim().split(/\s+/)[0] ?? '', at: Date.now() },
      ];
      keepNumbers(slug, next);
      setNumbers(next);
      setWaitMinutes(body.estimatedWaitMinutes);
      setAdding(false);
    } catch {
      setError(copy.unavailableBody);
    } finally {
      setSubmitting(false);
    }
  }

  function handleResetForFamily() {
    setAdding(true);
    setFullName('');
    setAgeText('');
    setSex('');
    setConsentWhatsapp(false);
    setConsentAmbient(false);
    setSymptomChip(null);
    setError(null);
  }

  return (
    <div lang={language} className={PAGE}>
      <ClinicBand name={`${clinicDisplayName} · ${copy.headerSuffix}`}>
        <LanguageWords label={copy.languageLabel} language={language} onChange={setLanguage} />
      </ClinicBand>
      <Offline language={language} />

      {numbers.length > 0 && !adding ? (
        <main id="token-card" className="soma-in flex flex-1 flex-col gap-4 p-5">
          <p className="font-semibold">{copy.checkedInBadge}</p>
          <ul className="flex flex-col gap-2">
            {numbers.map((n) => (
              <li key={n.token} className="bg-soma-band p-5">
                <p>{copy.tokenHeading}</p>
                <p className="font-soma-head text-[88px] font-bold leading-none tabular-nums">
                  {n.token}
                </p>
                <p>
                  {[
                    n.displayName,
                    n === numbers.at(-1) &&
                      waitMinutes !== null &&
                      `${copy.waitPrefix} ${waitMinutes} ${copy.waitUnit}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </li>
            ))}
          </ul>
          <p>{copy.confirmAtDesk}</p>
          <p className="font-semibold">{copy.waitForNewNumber}</p>
          <WordAction className="self-start whitespace-normal" onClick={handleResetForFamily}>
            {copy.anotherButton}
          </WordAction>
        </main>
      ) : unavailable ? (
        <main className="flex flex-1 flex-col gap-3 p-5">
          <h1 className={TITLE}>{copy.unavailableTitle}</h1>
          <p>{copy.unavailableBody}</p>
        </main>
      ) : (
        <main id="checkin-form" className="flex-1 p-5">
          <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
            <div>
              <h1 className={TITLE}>{copy.title}</h1>
              <p className="text-soma-muted">{copy.subtitle}</p>
              {adding && (
                <WordAction onClick={() => setAdding(false)}>{copy.backToNumber}</WordAction>
              )}
            </div>

            <Field
              id="qr-phone-input"
              label={copy.mobileLabel}
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={phone}
              placeholder={copy.mobilePlaceholder}
              onChange={(e) => {
                setPhone(e.target.value);
                setError(null);
              }}
            />
            <Field
              label={copy.fullNameLabel}
              type="text"
              value={fullName}
              maxLength={120}
              placeholder={copy.fullNamePlaceholder}
              onChange={(e) => setFullName(e.target.value)}
            />
            <div className="grid grid-cols-2 gap-4">
              <Field
                label={copy.ageLabel}
                type="number"
                min={0}
                max={130}
                value={ageText}
                onChange={(e) => setAgeText(e.target.value)}
              />
              <SelectField
                label={copy.sexLabel}
                value={sex}
                onChange={(e) => setSex(e.target.value as typeof sex)}
              >
                <option value="">{copy.sexUnset}</option>
                <option value="male">{copy.sexOptions.male}</option>
                <option value="female">{copy.sexOptions.female}</option>
                <option value="other">{copy.sexOptions.other}</option>
              </SelectField>
            </div>

            <div role="group" aria-label={copy.symptomLabel}>
              <span className="block text-soma-sm text-soma-muted">{copy.symptomLabel}</span>
              <div className="flex flex-wrap gap-x-6">
                {symptomChips.map((chip) => {
                  const active = symptomChip === chip;
                  return (
                    <Word
                      key={chip}
                      on={active}
                      onClick={() => setSymptomChip(active ? null : chip)}
                    >
                      {translateSymptomChip(chip, language)}
                    </Word>
                  );
                })}
              </div>
            </div>

            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={consentWhatsapp}
                onChange={(e) => setConsentWhatsapp(e.target.checked)}
                className="h-[22px] w-[22px] flex-none accent-soma-pen"
              />
              <span>
                <span className="font-semibold">{copy.agreeWhatsapp}</span>{' '}
                {CONSENT_NOTICES[language].whatsapp_rx}
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={consentAmbient}
                onChange={(e) => setConsentAmbient(e.target.checked)}
                className="h-[22px] w-[22px] flex-none accent-soma-pen"
              />
              <span>
                <span className="font-semibold">{copy.agreeRecording}</span>{' '}
                {CONSENT_NOTICES[language].ambient_recording}
              </span>
            </label>

            {error && <MessageLine tone="danger" lead={error} />}

            <FilledButton
              type="submit"
              className="min-h-[52px] w-full"
              busy={submitting}
              busyLabel={copy.submitting}
            >
              {copy.submitButton}
            </FilledButton>
          </form>
        </main>
      )}
    </div>
  );
}
