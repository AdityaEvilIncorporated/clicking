import type { RxApprover, RxDraft } from '@clinic-os/schemas';
import { cn } from '@clinic-os/ui';
import type { ReactNode } from 'react';
import { formatDateIst, nameWithAge } from '../../consult/format';
import {
  formatFollowUpForLang,
  renderMedLine,
  RX_LABELS,
  type PreviewLanguage,
} from '../../consult/rx-text';
import { resolveSignatureImgSrc } from '../../lib/clinic-api';
import type { ConsultWorkspaceDto } from '../../lib/consult-api';
import { formatVitals } from '../../lib/rx-pdf/format';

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

/** The prescription as the patient will get it. It is the only part of the page that prints. */
export function RxPaper({ workspace, rx, lang, approved = false, approver }: RxPaperProps) {
  const { clinic, patient, encounter } = workspace;
  const t = RX_LABELS[lang];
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
  const preprinted = clinic.letterhead.mode === 'preprinted';
  const signature = resolveSignatureImgSrc(doctor?.signature_url);
  const place = clinic.address
    ? [clinic.address, clinic.city, clinic.state].filter(Boolean).join(', ')
    : null;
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
  const date = (
    <span className="ml-auto shrink-0 tabular-nums text-soma-muted">
      {formatDateIst(encounter.created_at, lang)}
    </span>
  );
  const plan: [string, string | null][] = [
    [t.testsLabel, rx.investigations.map((i) => i.name).join(', ')],
    [t.adviceLabel, rx.advice.map((a) => a.text).join(', ')],
    [t.followUpLabel, formatFollowUpForLang(rx, lang)],
  ];

  return (
    <article
      lang={lang}
      data-rx-lang={lang}
      data-letterhead-mode={clinic.letterhead.mode}
      className="flex w-full flex-col gap-4 break-words bg-white px-5 py-6 sm:px-7"
      style={
        preprinted
          ? { paddingTop: `${Math.max(16, clinic.letterhead.top_margin_mm)}mm` }
          : undefined
      }
    >
      <header className="flex items-start gap-4">
        {/* Printed paper already carries the clinic's own heading. */}
        {!preprinted && (
          <div className="min-w-0">
            {clinic.letterhead.logo_url && (
              // A logo that does not load leaves no broken picture on the paper.
              <img
                src={clinic.letterhead.logo_url}
                alt=""
                data-rx-logo
                className="mb-1 h-12 max-w-[9rem] object-contain object-left"
                onError={(e) => {
                  e.currentTarget.hidden = true;
                }}
              />
            )}
            <h2 className="font-soma-head text-soma-title">{clinic.name}</h2>
            {place && <p className="text-soma-muted">{place}</p>}
            {doctorLine && <p>{doctorLine}</p>}
            {regLine && <p className="text-soma-muted">{regLine}</p>}
          </div>
        )}
        {date}
      </header>
      {!approved && (
        <p
          data-rx-draft-mark
          className="hidden text-soma-title font-bold text-soma-red print:block"
        >
          {DRAFT_MARK[lang]}
        </p>
      )}
      <div>
        <p className="text-soma-lg font-bold">{nameWithAge(patient)}</p>
        {vitals && <p className="tabular-nums">{vitals}</p>}
        {complaints && <Line label={t.complaintsPrefix}>{complaints}</Line>}
        {diagnosis && <Line label={t.diagnosisPrefix}>{diagnosis}</Line>}
      </div>
      <h3 className="font-soma-head text-soma-h2">{t.rxHeading}</h3>
      {rx.medications.length === 0 ? (
        <p className="text-soma-muted">{t.emptyRx}</p>
      ) : (
        <ol className="flex flex-col gap-3">
          {rx.medications.map((med, i) => {
            const { text, isPending } = renderMedLine(med, lang);
            return (
              <li key={i}>
                <p className="font-bold">
                  {`${i + 1}. ${med.brand ?? med.generic_salt ?? t.saltPending}`}
                </p>
                <p className={cn(med.generic_salt === null ? 'text-soma-red' : 'text-soma-muted')}>
                  {med.generic_salt ?? t.saltPending}
                </p>
                <p className={cn('tabular-nums', isPending && 'font-semibold text-soma-red')}>
                  {text}
                </p>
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
      <footer className="flex flex-col items-end pt-4 text-right">
        {signature && (
          <img src={signature} alt="Doctor signature" className="max-h-12 object-contain" />
        )}
        <p className="font-semibold">{doctorName}</p>
        <p className="text-soma-muted">{t.signatureLabel}</p>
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
