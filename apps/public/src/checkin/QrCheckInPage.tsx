import type { Language } from '@clinic-os/schemas';
import { loadDevanagariFont } from '@clinic-os/ui';
import { useEffect, useState, type FormEvent } from 'react';
import {
  CHECKIN_COPY,
  formatClinicNameFromCheckinSlug,
  formatMemberChipLabel,
  isValidMobileInput,
  translateSymptomChip,
  type CheckInClinicMeta,
  type FamilyMemberChip,
  type IssuedTokenResult,
} from './format';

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
  const [members, setMembers] = useState<FamilyMemberChip[]>([]);
  const [lookupDone, setLookupDone] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);

  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(null);
  const [addingNew, setAddingNew] = useState(false);
  const [fullName, setFullName] = useState('');
  const [ageText, setAgeText] = useState('');
  const [sex, setSex] = useState<'male' | 'female' | 'other'>('male');

  const [symptomChip, setSymptomChip] = useState<string | null>(null);
  const [consentWhatsapp, setConsentWhatsapp] = useState(true);
  const [consentAmbient, setConsentAmbient] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issuedToken, setIssuedToken] = useState<IssuedTokenResult | null>(initialToken ?? null);

  const copy = CHECKIN_COPY[language];
  const fontClass = language === 'hi' ? 'font-devanagari' : 'font-body';
  const clinicDisplayName = meta?.name ?? formatClinicNameFromCheckinSlug(slug);
  const symptomChips = meta?.symptomChips ?? ['Fever', 'Cough / Cold', 'Follow-up'];

  useEffect(() => {
    if (language === 'hi') {
      void loadDevanagariFont();
    }
  }, [language]);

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

  function handleLanguageChange(next: Language) {
    setLanguage(next);
    if (next === 'hi') {
      void loadDevanagariFont();
    }
  }

  async function runLookup(targetPhone: string) {
    if (!isValidMobileInput(targetPhone)) {
      setError(copy.invalidPhoneError);
      return;
    }
    setError(null);
    setLookingUp(true);
    try {
      const res = await fetch(`/api/public/checkin/${encodeURIComponent(slug)}/lookup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ phone: targetPhone }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        setError(errBody.error ?? copy.invalidPhoneError);
        return;
      }
      const body = (await res.json()) as { members?: FamilyMemberChip[] };
      const list = Array.isArray(body.members) ? body.members : [];
      setMembers(list);
      setLookupDone(true);
      if (list.length > 0 && list[0]) {
        setSelectedPatientId(list[0].id);
        setAddingNew(false);
      } else {
        setSelectedPatientId(null);
        setAddingNew(true);
      }
    } catch {
      setError(copy.unavailableBody);
    } finally {
      setLookingUp(false);
    }
  }

  function handlePhoneChange(next: string) {
    setPhone(next);
    setError(null);
    const digits = next.replace(/\D/g, '');
    if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
      void runLookup(next);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!isValidMobileInput(phone)) {
      setError(copy.invalidPhoneError);
      return;
    }
    const useNew = addingNew || !selectedPatientId;
    if (useNew && !fullName.trim()) {
      setError(copy.missingMemberError);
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
          ...(useNew
            ? {
                fullName: fullName.trim(),
                ageYears: Number.isInteger(parsedAge) ? parsedAge : null,
                sex,
              }
            : { patientId: selectedPatientId }),
          symptomChip,
          consentWhatsapp,
          consentAmbient,
          language,
        }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        setError(errBody.error ?? copy.unavailableBody);
        return;
      }
      const body = (await res.json()) as IssuedTokenResult;
      setIssuedToken({
        token: body.token,
        tokenNumber: body.tokenNumber,
        estimatedWaitMinutes: body.estimatedWaitMinutes,
        displayName: body.displayName,
      });
    } catch {
      setError(copy.unavailableBody);
    } finally {
      setSubmitting(false);
    }
  }

  function handleResetForFamily() {
    setIssuedToken(null);
    setSelectedPatientId(null);
    setAddingNew(true);
    setFullName('');
    setAgeText('');
    setSymptomChip(null);
    setError(null);
  }

  return (
    <div
      lang={language}
      className={`min-h-screen bg-light-background text-light-on-background ${fontClass} flex flex-col max-w-[390px] mx-auto sm:border-x sm:border-light-outline-variant`}
    >
      <header className="h-[52px] bg-light-surface border-b border-light-outline-variant px-gutter-lg flex items-center justify-between gap-gutter-sm sticky top-0 z-20">
        <span className="font-title text-title-md text-light-on-surface truncate">
          {`${clinicDisplayName} · ${copy.headerSuffix}`}
        </span>

        <div
          role="group"
          aria-label={copy.languageLabel}
          className="inline-flex rounded bg-light-surface-container p-gutter-xs shrink-0"
        >
          <button
            type="button"
            aria-pressed={language === 'en'}
            onClick={() => handleLanguageChange('en')}
            className={`min-h-[32px] px-gutter-sm py-gutter-xs rounded-sm font-label text-label-sm whitespace-nowrap transition-colors duration-state-change ${
              language === 'en'
                ? 'bg-light-surface text-light-on-surface shadow-card'
                : 'text-light-on-surface-variant hover:text-light-on-surface'
            }`}
          >
            EN
          </button>
          <button
            type="button"
            aria-pressed={language === 'hi'}
            onClick={() => handleLanguageChange('hi')}
            className={`min-h-[32px] px-gutter-sm py-gutter-xs rounded-sm font-label text-label-sm whitespace-nowrap transition-colors duration-state-change ${
              language === 'hi'
                ? 'bg-light-surface text-light-on-surface shadow-card'
                : 'text-light-on-surface-variant hover:text-light-on-surface'
            }`}
          >
            हिन्दी
          </button>
        </div>
      </header>

      {unavailable ? (
        <main className="flex-1 p-gutter-xl flex flex-col items-center justify-center text-center gap-gutter-md">
          <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col gap-gutter-sm">
            <h1 className="font-headline text-headline-md text-light-on-surface">
              {copy.unavailableTitle}
            </h1>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              {copy.unavailableBody}
            </p>
          </div>
        </main>
      ) : issuedToken ? (
        <main
          id="token-card"
          className="flex-1 p-gutter-xl flex flex-col items-center justify-center text-center gap-gutter-lg"
        >
          <span className="px-gutter-md py-gutter-xs rounded-full bg-safety-green-bg text-on-safety-green-bg font-label text-label-sm">
            {copy.checkedInBadge}
          </span>
          <div className="w-full bg-light-surface border-2 border-light-primary rounded-xl p-gutter-xl flex flex-col gap-gutter-xs">
            <span className="font-label text-label-sm text-light-on-surface-variant">
              {copy.tokenHeading}
            </span>
            <span
              className="font-mono font-bold text-light-primary tabular-nums leading-none"
              style={{ fontSize: '64px' }}
            >
              {issuedToken.token}
            </span>
            <p className="font-body text-body-md text-light-on-surface">
              {issuedToken.displayName} · {copy.waitPrefix} {issuedToken.estimatedWaitMinutes}{' '}
              {copy.waitUnit}
            </p>
          </div>
          <button
            type="button"
            onClick={handleResetForFamily}
            className="min-h-[44px] px-gutter-md font-label text-label-sm text-light-primary hover:underline"
          >
            {copy.anotherButton}
          </button>
        </main>
      ) : (
        <main id="checkin-form" className="flex-1 p-gutter-lg flex flex-col gap-gutter-md">
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="flex-1 flex flex-col gap-gutter-md"
          >
            <div>
              <h1 className="font-headline text-headline-md text-light-on-surface">{copy.title}</h1>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                {copy.subtitle}
              </p>
            </div>

            <div className="flex flex-col gap-gutter-xs">
              <label
                htmlFor="qr-phone-input"
                className="font-label text-label-sm text-light-on-surface-variant"
              >
                {copy.mobileLabel}
              </label>
              <div className="flex gap-gutter-xs">
                <input
                  id="qr-phone-input"
                  type="tel"
                  inputMode="tel"
                  value={phone}
                  placeholder={copy.mobilePlaceholder}
                  onChange={(e) => handlePhoneChange(e.target.value)}
                  className="flex-1 min-w-0 min-h-[44px] px-gutter-md rounded border border-light-primary bg-light-surface font-body text-body-md tabular-nums"
                />
                <button
                  type="button"
                  onClick={() => void runLookup(phone)}
                  disabled={lookingUp}
                  className="min-h-[44px] px-gutter-md rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-label text-label-sm hover:bg-light-surface-container whitespace-nowrap"
                >
                  {lookingUp ? copy.lookingUp : copy.lookupButton}
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-gutter-xs">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                {copy.familyLabel}
              </span>
              <div className="flex flex-wrap gap-gutter-xs">
                {members.map((m) => {
                  const selected = !addingNew && selectedPatientId === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        setSelectedPatientId(m.id);
                        setAddingNew(false);
                        setError(null);
                      }}
                      className={`min-h-[44px] px-gutter-md rounded-full font-label text-label-sm transition-colors duration-state-change ${
                        selected
                          ? 'bg-light-primary text-light-on-primary'
                          : 'bg-light-surface border border-light-outline-variant text-light-on-surface'
                      }`}
                    >
                      {formatMemberChipLabel(m)}
                    </button>
                  );
                })}
                <button
                  type="button"
                  aria-pressed={addingNew}
                  onClick={() => {
                    setAddingNew(true);
                    setSelectedPatientId(null);
                    setError(null);
                  }}
                  className={`min-h-[44px] px-gutter-md rounded-full border border-dashed font-label text-label-sm ${
                    addingNew
                      ? 'border-light-primary bg-light-primary-container text-light-on-primary-container'
                      : 'border-light-outline text-light-primary bg-light-surface'
                  }`}
                >
                  {copy.newMember}
                </button>
              </div>
            </div>

            {(addingNew || (lookupDone && members.length === 0)) && (
              <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-md flex flex-col gap-gutter-sm">
                <label className="flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    {copy.fullNameLabel}
                  </span>
                  <input
                    type="text"
                    value={fullName}
                    placeholder={copy.fullNamePlaceholder}
                    onChange={(e) => setFullName(e.target.value)}
                    className="min-h-[44px] px-gutter-md rounded border border-light-outline-variant bg-light-surface font-body text-body-md"
                  />
                </label>
                <div className="grid grid-cols-2 gap-gutter-sm">
                  <label className="flex flex-col gap-gutter-xs">
                    <span className="font-label text-label-sm text-light-on-surface-variant">
                      {copy.ageLabel}
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={130}
                      value={ageText}
                      onChange={(e) => setAgeText(e.target.value)}
                      className="min-h-[44px] px-gutter-md rounded border border-light-outline-variant bg-light-surface font-body text-body-md tabular-nums"
                    />
                  </label>
                  <label className="flex flex-col gap-gutter-xs">
                    <span className="font-label text-label-sm text-light-on-surface-variant">
                      {copy.sexLabel}
                    </span>
                    <select
                      value={sex}
                      onChange={(e) => setSex(e.target.value as 'male' | 'female' | 'other')}
                      className="min-h-[44px] px-gutter-sm rounded border border-light-outline-variant bg-light-surface font-body text-body-md"
                    >
                      <option value="male">{copy.sexOptions.male}</option>
                      <option value="female">{copy.sexOptions.female}</option>
                      <option value="other">{copy.sexOptions.other}</option>
                    </select>
                  </label>
                </div>
              </div>
            )}

            <div className="flex flex-col gap-gutter-xs">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                {copy.symptomLabel}
              </span>
              <div className="flex flex-wrap gap-gutter-xs">
                {symptomChips.map((chip) => {
                  const active = symptomChip === chip;
                  return (
                    <button
                      key={chip}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSymptomChip(active ? null : chip)}
                      className={`min-h-[36px] px-gutter-md rounded font-label text-label-sm transition-colors duration-state-change ${
                        active
                          ? 'bg-light-primary-container text-light-on-primary-container'
                          : 'bg-light-surface border border-light-outline-variant text-light-on-surface'
                      }`}
                    >
                      {translateSymptomChip(chip, language)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-md flex flex-col gap-gutter-sm">
              <label className="flex items-start gap-gutter-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={consentWhatsapp}
                  onChange={(e) => setConsentWhatsapp(e.target.checked)}
                  className="mt-1 rounded text-light-primary"
                />
                <span className="font-body text-body-sm text-light-on-surface">
                  {copy.consentWhatsapp}
                </span>
              </label>
              <label className="flex items-start gap-gutter-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={consentAmbient}
                  onChange={(e) => setConsentAmbient(e.target.checked)}
                  className="mt-1 rounded text-light-primary"
                />
                <span className="font-body text-body-sm text-light-on-surface">
                  {copy.consentAmbient}
                </span>
              </label>
            </div>

            {error && (
              <p
                role="alert"
                className="px-gutter-md py-gutter-sm rounded bg-safety-red-bg text-on-safety-red-bg font-body text-body-sm"
              >
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="mt-auto min-h-[48px] w-full rounded bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-lg transition-colors duration-state-change"
            >
              {submitting ? copy.submitting : copy.submitButton}
            </button>
          </form>
        </main>
      )}
    </div>
  );
}
