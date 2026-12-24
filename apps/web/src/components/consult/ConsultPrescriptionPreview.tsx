import type {
  Duration,
  Frequency,
  RxDraft,
  RxDraftDrug,
  RxSafetyOverride,
  Sex,
} from '@clinic-os/schemas';
import { cn, loadDevanagariFont } from '@clinic-os/ui';
import { RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { resolveSignatureImgSrc } from '../../lib/clinic-api';
import {
  formatDurationLong,
  type ConsultHistoryItemDto,
  type ConsultWorkspaceDto,
} from '../../lib/consult-api';

export type PreviewLanguage = 'en' | 'hi';

export interface ConsultPrescriptionPreviewProps {
  clinic: ConsultWorkspaceDto['clinic'];
  patient: ConsultWorkspaceDto['patient'];
  rx: RxDraft;
  encounterDateIso: string;
  history: ConsultHistoryItemDto[];
  onRepeatRx?: (pastRx: RxDraft) => void;
  language?: PreviewLanguage;
  onLanguageChange?: (language: PreviewLanguage) => void;
}

const LABELS = {
  en: {
    previewTab: 'Preview',
    historyTab: 'History',
    regPrefix: 'Reg:',
    complaintsPrefix: 'C/o:',
    diagnosisPrefix: 'Dx:',
    rxHeading: 'Rx',
    testsLabel: 'Tests:',
    adviceLabel: 'Advice:',
    followUpLabel: 'Follow-Up:',
    signatureLabel: 'Signature',
    dosePending: 'Dose pending',
    saltPending: 'Salt pending',
    emptyRx: 'Medicines added on the left appear here live.',
    emptyHistory: 'No past approved prescriptions for this patient.',
    repeatRx: 'Repeat Rx',
  },
  hi: {
    previewTab: 'पर्ची',
    historyTab: 'इतिहास',
    regPrefix: 'पंजीकरण:',
    complaintsPrefix: 'लक्षण:',
    diagnosisPrefix: 'निदान:',
    rxHeading: 'दवाइयाँ',
    testsLabel: 'जाँच:',
    adviceLabel: 'सलाह:',
    followUpLabel: 'पुनः परामर्श:',
    signatureLabel: 'हस्ताक्षर',
    dosePending: 'खुराक बाकी',
    saltPending: 'सॉल्ट बाकी',
    emptyRx: 'बाईं ओर जोड़ी गई दवाइयाँ यहाँ दिखाई देंगी।',
    emptyHistory: 'इस मरीज़ की कोई पुरानी स्वीकृत पर्ची नहीं है।',
    repeatRx: 'पर्ची दोहराएँ',
  },
} as const;

const HINDI_FREQ_MAP: Readonly<Record<string, string>> = {
  '1-1-1': 'सुबह-दोपहर-रात',
  '1-0-1': 'सुबह-रात',
  '1-0-0': 'सुबह',
  '0-1-0': 'दोपहर',
  '0-0-1': 'रात को',
  '1-1-1-1': 'दिन में 4 बार',
  OD: 'दिन में 1 बार',
  BD: 'दिन में 2 बार',
  TDS: 'दिन में 3 बार',
  QID: 'दिन में 4 बार',
  HS: 'रात को सोते समय',
  SOS: 'जरूरत पड़ने पर',
  STAT: 'तुरंत एक बार',
  Q4H: 'हर 4 घंटे',
  Q6H: 'हर 6 घंटे',
  Q8H: 'हर 8 घंटे',
  Q12H: 'हर 12 घंटे',
  ALT_DAY: 'एक दिन छोड़कर',
  WEEKLY: 'सप्ताह में एक बार',
  MONTHLY: 'महीने में एक बार',
};

const HINDI_TIMING_MAP: Readonly<Record<string, string>> = {
  'after food': 'खाने के बाद',
  'before food': 'खाने से पहले',
  'at bedtime': 'सोते समय',
  'empty stomach': 'खाली पेट',
  'with water': 'पानी के साथ',
};

function formatDateIst(iso: string, lang: PreviewLanguage): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  }).format(d);
}

function formatAgeSex(age: number | null, sex: Sex | null): string {
  const sexShort = sex === 'male' ? 'M' : sex === 'female' ? 'F' : sex === 'other' ? 'O' : '';
  if (age !== null && sexShort) return `${age}${sexShort}`;
  if (age !== null) return `${age}y`;
  return sexShort;
}

function formatFrequencyForLang(freq: Frequency, lang: PreviewLanguage): string {
  if (lang === 'en') return freq;
  return HINDI_FREQ_MAP[freq] ?? freq;
}

function formatTimingForLang(instructions: string | null, lang: PreviewLanguage): string | null {
  if (!instructions) return null;
  const trimmed = instructions.trim();
  if (!trimmed) return null;
  if (lang === 'en') return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return HINDI_TIMING_MAP[trimmed.toLowerCase()] ?? trimmed;
}

function formatDurationForLang(duration: Duration, lang: PreviewLanguage): string {
  if (lang === 'en') return formatDurationLong(duration);
  if (duration === 'CONTINUE') return 'लगातार जारी रखें';
  const unitHi = duration.unit === 'days' ? 'दिन' : duration.unit === 'weeks' ? 'सप्ताह' : 'महीने';
  return `${duration.value} ${unitHi}`;
}

function formatDoseForLang(dose: string, lang: PreviewLanguage): string {
  if (lang === 'en') return dose;
  return dose
    .replace(/\btablets?\b/gi, 'गोली')
    .replace(/\bcapsules?\b/gi, 'कैप्सूल')
    .replace(/\bpuffs?\b/gi, 'पफ')
    .replace(/\bml\b/gi, 'मि.ली.');
}

function formatFollowUpForLang(rx: RxDraft, lang: PreviewLanguage): string | null {
  if (!rx.follow_up) return null;
  const { after_days, condition } = rx.follow_up;
  if (lang === 'hi') {
    if (after_days !== null && condition) return `${after_days} दिन बाद (${condition})`;
    if (after_days !== null) return `${after_days} दिन बाद`;
    return condition;
  }
  if (after_days !== null && condition) return `After ${after_days} days (${condition})`;
  if (after_days !== null) return `After ${after_days} ${after_days === 1 ? 'day' : 'days'}`;
  return condition;
}

function renderMedLine(
  med: RxDraftDrug,
  lang: PreviewLanguage,
): { text: string; isPending: boolean } {
  const t = LABELS[lang];
  const isPending = med.dose === null || med.frequency === null || med.duration === null;
  const parts: string[] = [];

  if (med.dose === null || med.frequency === null) {
    parts.push(t.dosePending);
  } else {
    parts.push(formatFrequencyForLang(med.frequency, lang));
    if (med.dose.trim().toLowerCase() !== '1 tablet') {
      parts.push(formatDoseForLang(med.dose, lang));
    }
  }

  const timing = formatTimingForLang(med.instructions, lang);
  if (timing) parts.push(timing);

  if (med.duration === null) {
    if (parts[0] !== t.dosePending) parts.push(t.dosePending);
  } else {
    parts.push(formatDurationForLang(med.duration, lang));
  }

  return { text: parts.join(' · '), isPending };
}

const OVERRIDE_LABELS: Readonly<Record<string, string>> = {
  ALLERGY: 'Allergy',
  MAX_DAILY_DOSE: 'Max daily dose',
  DUPLICATE_SALT: 'Duplicate salt',
};

/** e.g. "Allergy warning (penicillin) overridden for Augmentin 625: tolerated before". */
function describeOverride(o: RxSafetyOverride, rx: RxDraft): string {
  const label = OVERRIDE_LABELS[o.code] ?? 'Safety';
  const meds = o.indexes
    .map((i) => rx.medications[i]?.brand ?? rx.medications[i]?.generic_salt)
    .filter(Boolean)
    .join(', ');
  return `${label} warning${o.subject ? ` (${o.subject})` : ''} overridden${
    meds ? ` for ${meds}` : ''
  }: ${o.reason}`;
}

export function ConsultPrescriptionPreview({
  clinic,
  patient,
  rx,
  encounterDateIso,
  history,
  onRepeatRx,
  language: controlledLang,
  onLanguageChange,
}: ConsultPrescriptionPreviewProps) {
  const [tab, setTab] = useState<'preview' | 'history'>('preview');
  const [uncontrolledLang, setUncontrolledLang] = useState<PreviewLanguage>('en');
  const lang = controlledLang ?? uncontrolledLang;

  const handleLanguageChange = (next: PreviewLanguage) => {
    setUncontrolledLang(next);
    onLanguageChange?.(next);
    if (next === 'hi') {
      void loadDevanagariFont().catch(() => undefined);
    }
  };

  const t = LABELS[lang];
  const ageSex = formatAgeSex(patient.age_years, patient.sex);
  const complaintsText = rx.chief_complaints.map((c) => c.text).join(', ');
  const diagnosisText = rx.diagnosis.map((d) => d.text).join(', ');
  const testsText = rx.investigations.map((i) => i.name).join(', ');
  const adviceText = rx.advice.map((a) => a.text).join(', ');
  const followUpText = formatFollowUpForLang(rx, lang);
  const signatureSrc = resolveSignatureImgSrc(clinic.doctor_profile?.signature_url);
  const isPreprinted = clinic.letterhead.mode === 'preprinted';

  const qualificationsText = clinic.doctor_profile?.qualifications.filter(Boolean).join(', ');
  const doctorSubline = [
    clinic.doctor_name,
    qualificationsText || null,
    clinic.doctor_profile?.specialty ? `(${clinic.doctor_profile.specialty})` : null,
  ]
    .filter((v): v is string => Boolean(v && v.trim()))
    .join(' · ');

  const regLine = clinic.doctor_profile?.registration_number
    ? clinic.doctor_profile.council
      ? `${clinic.doctor_profile.council} ${t.regPrefix} ${clinic.doctor_profile.registration_number}`
      : `${t.regPrefix} ${clinic.doctor_profile.registration_number}`
    : null;

  return (
    <aside
      aria-label="Live prescription preview"
      className="bg-light-surface-container p-gutter-xl flex flex-col gap-gutter-lg overflow-y-auto"
    >
      {/* Top quiet tab switcher + 1-language dropdown */}
      <div className="max-w-xl w-full mx-auto flex items-center justify-between gap-gutter-md">
        <div
          role="tablist"
          aria-label="Right pane view"
          className="flex items-center gap-gutter-lg"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'preview'}
            onClick={() => setTab('preview')}
            className={cn(
              'pb-1 font-label text-label-sm border-b-2 transition-colors duration-state-change',
              tab === 'preview'
                ? 'text-light-on-surface border-light-primary'
                : 'text-light-on-surface-variant border-transparent hover:text-light-on-surface',
            )}
          >
            {LABELS.en.previewTab}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'history'}
            onClick={() => setTab('history')}
            className={cn(
              'pb-1 font-label text-label-sm border-b-2 transition-colors duration-state-change',
              tab === 'history'
                ? 'text-light-on-surface border-light-primary'
                : 'text-light-on-surface-variant border-transparent hover:text-light-on-surface',
            )}
          >
            {LABELS.en.historyTab}
            {history.length > 0 ? ` (${history.length})` : ''}
          </button>
        </div>

        <select
          aria-label="Prescription language"
          value={lang}
          onChange={(e) => handleLanguageChange(e.target.value === 'hi' ? 'hi' : 'en')}
          className="h-8 pl-gutter-sm pr-gutter-xl rounded border border-light-outline-variant bg-light-surface font-label text-label-sm text-light-on-surface focus:border-light-primary focus:ring-1 focus:ring-light-primary"
        >
          <option value="en">English</option>
          <option value="hi">Hindi</option>
        </select>
      </div>

      {tab === 'preview' ? (
        /* Crisp A4 White Prescription Sheet */
        <article
          data-rx-lang={lang}
          data-letterhead-mode={clinic.letterhead.mode}
          className={cn(
            'max-w-xl w-full mx-auto bg-light-surface border border-light-outline-variant rounded-lg p-10 flex flex-col gap-gutter-xl',
            lang === 'hi' && 'font-devanagari',
          )}
          style={
            isPreprinted
              ? { paddingTop: `${Math.max(16, clinic.letterhead.top_margin_mm)}mm` }
              : undefined
          }
        >
          {/* Clinic & Doctor Header (omitted on pre-printed stationery to preserve blank top margin) */}
          {isPreprinted ? (
            <header className="border-b border-light-outline-variant pb-gutter-md flex items-center justify-end">
              <span className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
                {formatDateIst(encounterDateIso, lang)}
              </span>
            </header>
          ) : (
            <header className="border-b border-light-outline-variant pb-gutter-lg flex items-start justify-between gap-gutter-lg">
              <div className="flex flex-col gap-gutter-xs">
                <h2 className="font-headline text-headline-md text-light-primary">{clinic.name}</h2>
                {doctorSubline && (
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    {doctorSubline}
                  </p>
                )}
                {regLine && (
                  <p className="font-mono text-mono-sm text-light-on-surface-variant">{regLine}</p>
                )}
              </div>
              <span className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums shrink-0">
                {formatDateIst(encounterDateIso, lang)}
              </span>
            </header>
          )}

          {/* Patient & Diagnosis Summary */}
          <div className="flex items-baseline justify-between gap-gutter-lg pb-gutter-md border-b border-light-outline-variant">
            <div className="flex flex-col gap-gutter-xs min-w-0">
              <span className="font-title text-title-md text-light-on-surface">
                {ageSex ? `${patient.full_name} · ${ageSex}` : patient.full_name}
              </span>
              {complaintsText && (
                <span className="font-body text-body-sm text-light-on-surface-variant">
                  {t.complaintsPrefix} {complaintsText}
                </span>
              )}
            </div>
            {diagnosisText && (
              <span className="font-label text-label-lg text-light-on-surface text-right shrink-0">
                {t.diagnosisPrefix} {diagnosisText}
              </span>
            )}
          </div>

          {/* Single-Language Rx List */}
          <div className="flex flex-col gap-gutter-lg">
            <span className="font-label text-label-sm text-light-on-surface-variant tracking-wide">
              {t.rxHeading}
            </span>

            {rx.medications.length === 0 ? (
              <p className="font-body text-body-sm text-light-outline">{t.emptyRx}</p>
            ) : (
              rx.medications.map((med, idx) => {
                const { text, isPending } = renderMedLine(med, lang);
                const brandLabel = med.brand ?? med.generic_salt ?? '—';
                return (
                  <div
                    key={`${idx}-${brandLabel}`}
                    className="flex items-baseline justify-between gap-gutter-md"
                  >
                    <div className="min-w-0">
                      <p className="font-label text-label-lg text-light-on-surface">
                        {idx + 1}. {brandLabel}
                      </p>
                      <p
                        className={cn(
                          'font-body text-body-sm',
                          med.generic_salt === null
                            ? 'text-safety-red'
                            : 'text-light-on-surface-variant',
                        )}
                      >
                        {med.generic_salt ?? t.saltPending}
                      </p>
                    </div>
                    <span
                      className={cn(
                        'font-body text-body-sm tabular-nums text-right shrink-0',
                        isPending ? 'text-safety-red' : 'text-light-on-surface',
                      )}
                    >
                      {text}
                    </span>
                  </div>
                );
              })
            )}
          </div>

          {/* Tests, Advice & Follow-Up */}
          {(testsText || adviceText || followUpText) && (
            <div className="pt-gutter-lg border-t border-light-outline-variant flex flex-col gap-gutter-sm">
              {testsText && (
                <p className="font-body text-body-sm text-light-on-surface">
                  <span className="font-label text-label-sm text-light-on-surface-variant mr-gutter-sm">
                    {t.testsLabel}
                  </span>
                  <span>{testsText}</span>
                </p>
              )}
              {adviceText && (
                <p className="font-body text-body-sm text-light-on-surface">
                  <span className="font-label text-label-sm text-light-on-surface-variant mr-gutter-sm">
                    {t.adviceLabel}
                  </span>
                  <span>{adviceText}</span>
                </p>
              )}
              {followUpText && (
                <p className="font-body text-body-sm text-light-on-surface">
                  <span className="font-label text-label-sm text-light-on-surface-variant mr-gutter-sm">
                    {t.followUpLabel}
                  </span>
                  <span>{followUpText}</span>
                </p>
              )}
            </div>
          )}

          {/* Signature Footer */}
          <footer className="pt-gutter-xl flex items-end justify-end">
            <div className="text-right flex flex-col items-end gap-1">
              {signatureSrc && (
                <img
                  src={signatureSrc}
                  alt="Doctor signature"
                  className="max-h-12 object-contain"
                />
              )}
              <p className="font-label text-label-lg text-light-on-surface">{clinic.doctor_name}</p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                {t.signatureLabel}
              </p>
            </div>
          </footer>
        </article>
      ) : (
        /* History Tab */
        <div className="max-w-xl w-full mx-auto flex flex-col gap-gutter-md">
          {history.length === 0 ? (
            <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xl text-center font-body text-body-sm text-light-on-surface-variant">
              {t.emptyHistory}
            </div>
          ) : (
            history.map((item) => {
              const dx = item.structured_rx.diagnosis.map((d) => d.text).join(', ');
              return (
                <div
                  key={item.id}
                  className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-md"
                >
                  <div className="flex items-center justify-between gap-gutter-sm border-b border-light-outline-variant pb-gutter-sm">
                    <div className="min-w-0">
                      <p className="font-label text-label-lg text-light-on-surface truncate">
                        {dx || 'Prescription'}
                      </p>
                      <p className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
                        {item.approved_at ? formatDateIst(item.approved_at, 'en') : '—'} · v
                        {item.version}
                      </p>
                    </div>
                    {onRepeatRx && (
                      <button
                        type="button"
                        onClick={() => onRepeatRx(item.structured_rx)}
                        className="min-h-[34px] px-gutter-md rounded border border-light-outline-variant bg-light-surface hover:bg-light-surface-container font-label text-label-sm text-clinical-teal inline-flex items-center gap-1.5 shrink-0 transition-colors duration-state-change"
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Repeat Rx</span>
                      </button>
                    )}
                  </div>
                  <ul className="flex flex-col gap-1.5">
                    {item.structured_rx.medications.map((m, i) => (
                      <li
                        key={`${item.id}-${i}`}
                        className="flex items-baseline justify-between gap-gutter-sm font-body text-body-sm"
                      >
                        <span className="text-light-on-surface font-medium truncate">
                          {i + 1}. {m.brand ?? m.generic_salt}
                        </span>
                        <span className="text-light-on-surface-variant tabular-nums shrink-0">
                          {[m.frequency, formatDurationLong(m.duration)]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {(item.safety_overrides ?? []).map((o, i) => (
                    <p
                      key={`${item.id}-override-${i}`}
                      data-rx-override={o.code}
                      className="font-body text-body-sm text-light-on-surface-variant"
                    >
                      {describeOverride(o, item.structured_rx)}
                    </p>
                  ))}
                </div>
              );
            })
          )}
        </div>
      )}
    </aside>
  );
}
