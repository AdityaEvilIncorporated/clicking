import type { RxApprover, RxDraft } from '@clinic-os/schemas';
import { cn, useListIsLive, Written } from '@clinic-os/ui';
import type { ReactNode } from 'react';
import { formatDateIst, nameWithAge } from '../../consult/format';
import {
  formatFollowUpForLang,
  renderMedLine,
  RX_LABELS,
  type PreviewLanguage,
} from '../../consult/rx-text';
import { resolveLogoImgSrc, resolveSignatureImgSrc } from '../../lib/clinic-api';
import type { ConsultWorkspaceDto } from '../../lib/consult-api';
import { formatVitals } from '../../lib/rx-pdf/format';
import { resolvePalette, resolveStyle } from '../../lib/rx-pdf/letterhead-theme';

export interface RxPaperProps {
  workspace: ConsultWorkspaceDto;
  rx: RxDraft;
  lang: PreviewLanguage;
  /** True only while `rx` is exactly what was approved. Left out, the paper prints as a draft. */
  approved?: boolean;
  /** The doctor saved with the approved prescription. */
  approver?: RxApprover | null | undefined;
}

const DRAFT_MARK: Readonly<Record<PreviewLanguage, string>> = {
  en: 'Draft, not approved',
  hi: 'ड्राफ़्ट, स्वीकृत नहीं',
};

function MedicalEmblem({ color, className }: { color: string; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 36 42"
      className={cn('h-10 w-9 shrink-0', className)}
      fill="none"
    >
      <line x1="18" y1="5" x2="18" y2="39" stroke={color} strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="18" cy="4" r="2.6" fill={color} />
      <path
        d="M18 11 C11 7, 5 9, 2 12 C6 15, 11 14, 18 16 C25 14, 30 15, 34 12 C31 9, 25 7, 18 11 Z"
        fill={color}
      />
      <path
        d="M12 18 C24 18, 24 24, 12 24 C23 24, 23 30, 14 31 C20 31, 21 35, 18 37"
        stroke={color}
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** The prescription as the patient will get it. It is the only part of the page that prints. */
export function RxPaper({ workspace, rx, lang, approved = false, approver }: RxPaperProps) {
  const { clinic, patient, encounter } = workspace;
  const live = useListIsLive();
  const t = RX_LABELS[lang];
  const lh = clinic.letterhead;
  const styleKind = resolveStyle(lh.style);
  const palette = resolvePalette(lh.accent_color);
  const isHospital = styleKind === 'hospital';
  const isMinimal = styleKind === 'minimal';
  const accent = isMinimal ? '#14171F' : palette.primary;
  const showEmblem = lh.show_emblem !== false;
  const showDrugCount = lh.show_drug_count === true || (isHospital && lh.show_drug_count !== false);
  const validDays = lh.valid_days ?? null;

  // An approved paper names its approver, never whoever is reading it. The reader's signature and
  // specialty are added only when they are that doctor.
  const own = clinic.doctor_profile;
  const isOwn =
    own?.registration_number === approver?.registration_number &&
    own?.council === approver?.council;
  const doctor = !approved
    ? own
    : approver
      ? {
          ...approver,
          specialty: isOwn ? own?.specialty : null,
          signature_url: isOwn ? own?.signature_url : null,
        }
      : null;
  const doctorName = approved ? approver?.name : clinic.doctor_name;
  const preprinted = lh.mode === 'preprinted';
  const signature = resolveSignatureImgSrc(doctor?.signature_url);
  const logoSrc = resolveLogoImgSrc(lh.logo_url);
  const place = [clinic.address, clinic.city, clinic.state].filter(Boolean).join(', ') || null;
  const contactItems = [clinic.phone, lh.email, lh.opening_hours].filter((v): v is string =>
    Boolean(v && v.trim()),
  );
  const badgeLines = (
    lh.header_badge?.trim() || [clinic.name, clinic.city].filter(Boolean).join('\n')
  )
    .split('\n')
    .filter(Boolean);
  const footerLine = lh.footer_note?.trim() || (isHospital ? place : null);

  const vitals = formatVitals(encounter.vitals, lang);
  const complaints = rx.chief_complaints.map((c) => c.text).join(', ');
  const diagnosis = rx.diagnosis.map((d) => d.text).join(', ');
  const doctorLine = [
    doctorName,
    doctor?.qualifications.filter(Boolean).join(', '),
    doctor?.specialty ? `(${doctor.specialty})` : null,
  ]
    .filter((v) => v?.trim())
    .join(' · ');
  const regLine = doctor?.registration_number
    ? [doctor.council, t.regPrefix, doctor.registration_number].filter(Boolean).join(' ')
    : null;
  const dateText = formatDateIst(encounter.created_at, lang);
  const plan: [string, string | null][] = [
    [t.testsLabel, rx.investigations.map((i) => i.name).join(', ')],
    [t.adviceLabel, rx.advice.map((a) => a.text).join(', ')],
    [t.followUpLabel, formatFollowUpForLang(rx, lang)],
  ];

  return (
    <article
      lang={lang}
      data-rx-lang={lang}
      data-letterhead-mode={lh.mode}
      data-letterhead-style={styleKind}
      className="flex w-full flex-col gap-4 break-words bg-white px-5 py-6 sm:px-7"
      style={preprinted ? { paddingTop: `${Math.max(16, lh.top_margin_mm)}mm` } : undefined}
    >
      {/* Printed paper already carries the clinic's own heading. */}
      {!preprinted && isHospital ? (
        <header className="flex flex-col gap-1.5">
          <div className="flex items-stretch">
            <div
              className="z-10 flex w-28 shrink-0 flex-col items-center justify-center rounded-xl px-2.5 py-2 text-center"
              style={{ backgroundColor: palette.primary, color: palette.textOnPrimary }}
            >
              {logoSrc && (
                <img
                  src={logoSrc}
                  alt=""
                  data-rx-logo
                  className="mb-1 h-8 max-w-[5rem] object-contain"
                  onError={(e) => {
                    e.currentTarget.hidden = true;
                  }}
                />
              )}
              {badgeLines.map((line, idx) => (
                <p key={idx} className="text-[10px] font-semibold leading-tight">
                  {line}
                </p>
              ))}
            </div>
            <div
              className="-ml-3 flex min-w-0 flex-1 items-center justify-between gap-2 rounded-r-xl py-2.5 pl-6 pr-3"
              style={{ backgroundColor: palette.tint }}
            >
              <div className="min-w-0">
                <h2 className="font-soma-head text-soma-title font-bold leading-snug text-soma-ink">
                  {doctorName || clinic.name}
                </h2>
                {(doctor?.qualifications.length || doctor?.registration_number) && (
                  <p className="text-soma-sm text-soma-ink">
                    {[
                      doctor?.qualifications.filter(Boolean).join(', '),
                      doctor?.registration_number
                        ? `${t.regPrefix} ${doctor.registration_number}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}
                {lh.doctor_credentials?.trim() ? (
                  <p className="whitespace-pre-line text-soma-sm text-soma-muted">
                    {lh.doctor_credentials.trim()}
                  </p>
                ) : doctor?.specialty ? (
                  <p className="text-soma-sm text-soma-muted">{doctor.specialty}</p>
                ) : null}
              </div>
              {showEmblem && <MedicalEmblem color={palette.emblem} />}
            </div>
          </div>
          {contactItems.length > 0 && (
            <div
              className="flex flex-wrap items-center justify-center gap-x-4 gap-y-0.5 rounded-md px-3 py-1 text-soma-sm font-semibold"
              style={{ backgroundColor: palette.primary, color: palette.textOnPrimary }}
            >
              {contactItems.map((item, idx) => (
                <span key={idx}>{item}</span>
              ))}
            </div>
          )}
        </header>
      ) : !preprinted ? (
        <header
          className="flex items-start gap-4 pb-2"
          style={{
            borderBottom: `${isMinimal ? '1px' : '2px'} solid ${accent}`,
          }}
        >
          <div className="min-w-0 flex-1">
            {logoSrc && (
              // A logo that does not load leaves no broken picture on the paper.
              <img
                src={logoSrc}
                alt=""
                data-rx-logo
                className="mb-1 h-12 max-w-[9rem] object-contain object-left"
                onError={(e) => {
                  e.currentTarget.hidden = true;
                }}
              />
            )}
            <h2 className="font-soma-head text-soma-title" style={{ color: accent }}>
              {clinic.name}
            </h2>
            {place && <p className="text-soma-muted">{place}</p>}
            {contactItems.length > 0 && (
              <p className="text-soma-sm text-soma-muted">{contactItems.join(' · ')}</p>
            )}
            {doctorLine && <p>{doctorLine}</p>}
            {regLine && <p className="text-soma-muted">{regLine}</p>}
            {lh.doctor_credentials?.trim() && (
              <p className="whitespace-pre-line text-soma-sm text-soma-muted">
                {lh.doctor_credentials.trim()}
              </p>
            )}
          </div>
          <span className="ml-auto shrink-0 tabular-nums text-soma-muted">{dateText}</span>
        </header>
      ) : (
        <header className="flex items-start gap-4">
          <span className="ml-auto shrink-0 tabular-nums text-soma-muted">{dateText}</span>
        </header>
      )}

      {!approved && (
        <p
          data-rx-draft-mark
          className="hidden text-soma-title font-bold text-soma-red print:block"
        >
          {DRAFT_MARK[lang]}
        </p>
      )}

      <div
        className={cn(
          isHospital && !preprinted ? 'flex items-start justify-between gap-4 py-2' : '',
        )}
        style={
          isHospital && !preprinted
            ? {
                borderTop: `2px solid ${palette.primary}`,
                borderBottom: `2px solid ${palette.primary}`,
              }
            : undefined
        }
      >
        <div className="min-w-0">
          <p className="text-soma-lg font-bold">{nameWithAge(patient)}</p>
          {isHospital && !preprinted && patient.phone && (
            <p className="text-soma-sm tabular-nums text-soma-muted">{patient.phone}</p>
          )}
          {vitals && <p className="tabular-nums">{vitals}</p>}
          {complaints && <Line label={t.complaintsPrefix}>{complaints}</Line>}
          {diagnosis && <Line label={t.diagnosisPrefix}>{diagnosis}</Line>}
        </div>
        {isHospital && !preprinted && (
          <span className="shrink-0 text-soma-sm tabular-nums text-soma-muted">{dateText}</span>
        )}
      </div>

      <h3 className="font-soma-head text-soma-h2" style={{ color: accent }}>
        {t.rxHeading}
      </h3>
      {rx.medications.length === 0 ? (
        <p className="text-soma-muted">{t.emptyRx}</p>
      ) : (
        <ol className="flex flex-col gap-3">
          {rx.medications.map((med, i) => {
            const { text, isPending } = renderMedLine(med, lang, approved);
            const name = med.brand ?? med.generic_salt ?? '';
            return (
              // A medicine added now is written onto the paper; the ones already there stay still.
              <li key={`${i}-${name}`}>
                <Written on={live}>
                  <p className="font-bold">{`${i + 1}. ${name}`}</p>
                  {med.generic_salt && <p className="text-soma-muted">{med.generic_salt}</p>}
                  <p className={cn('tabular-nums', isPending && 'font-semibold text-soma-red')}>
                    {text}
                  </p>
                </Written>
              </li>
            );
          })}
        </ol>
      )}
      {plan.some(([, text]) => text) && (
        <div>
          {plan.map(([label, text]) =>
            text ? (
              <Line key={label} label={label}>
                {text}
              </Line>
            ) : null,
          )}
        </div>
      )}
      <footer className="flex flex-col gap-3 pt-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1 text-soma-sm">
            {showDrugCount && (
              <p className="flex items-center gap-2 text-soma-ink">
                <span>{lang === 'hi' ? 'कुल दवाइयाँ:' : 'No. of drugs prescribed'}</span>
                <span className="inline-flex min-w-[1.75rem] items-center justify-center rounded border border-soma-ink px-1.5 py-0.5 font-bold tabular-nums">
                  {rx.medications.length}
                </span>
              </p>
            )}
            {validDays ? (
              <p className="text-soma-muted">
                {lang === 'hi'
                  ? `(यह पर्चा ${validDays} दिनों के लिए मान्य है)`
                  : `(Prescription valid for ${validDays} days)`}
              </p>
            ) : null}
          </div>
          <div className="flex flex-col items-end text-right">
            {/* Signed at the moment of approval. */}
            <Written key={approved ? 'approved' : 'draft'} on={approved && live}>
              {signature && (
                <img
                  src={signature}
                  alt="Doctor signature"
                  className="ml-auto max-h-12 object-contain"
                />
              )}
              <p className="font-semibold">
                {isHospital && doctorName ? `(${doctorName})` : doctorName}
              </p>
            </Written>
            {approved && (
              // On the screen only: the paper has its own signature line.
              <span
                aria-hidden="true"
                className={cn(
                  'mb-1 mt-0.5 h-0.5 w-full min-w-28 origin-left bg-soma-pen print:hidden',
                  live && 'soma-sign',
                )}
              />
            )}
            <p className="text-soma-muted">{t.signatureLabel}</p>
          </div>
        </div>
        {!preprinted && footerLine && (
          <p
            className="pt-2 text-center text-soma-sm text-soma-ink"
            style={{ borderTop: `2px solid ${accent}` }}
          >
            {footerLine}
          </p>
        )}
      </footer>
    </article>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <p>
      <span className="text-soma-muted">{label}</span> {children}
    </p>
  );
}
