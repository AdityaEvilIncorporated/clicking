import type { RxDraft } from '@clinic-os/schemas';
import { durationLong, sentenceCase } from './model';
import type { ConsultView } from './api';

/** One-line "Ramesh Verma · 48M". */
export function patientLine(p: ConsultView['patient']): string {
  const sex = p.sex === 'male' ? 'M' : p.sex === 'female' ? 'F' : p.sex === 'other' ? 'O' : '';
  const age = p.age_years === null ? '' : String(p.age_years);
  return age || sex ? `${p.full_name} · ${age}${sex}` : p.full_name;
}

const dateIn = (d: Date) =>
  d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });

export interface RxPaperProps {
  view: ConsultView;
  rx: RxDraft;
  /** Fixed for tests and screenshots. */
  today?: Date;
}

/** The live A4 prescription preview, in one language (English). Nothing here is editable. */
export function RxPaper({ view, rx, today = new Date() }: RxPaperProps) {
  const d = view.doctor;
  const credentials = [d.qualifications.join(', '), d.specialty ? `(${d.specialty})` : '']
    .filter(Boolean)
    .join(' ');
  const complaints = rx.chief_complaints.map((c) => c.text).join(', ');
  const dx = rx.diagnosis.map((x) => x.text).join(', ');
  const provisional = rx.diagnosis.some((x) => x.certainty === 'provisional');
  const tests = rx.investigations.map((i) => i.name).join(', ');
  const advice = rx.advice.map((a) => a.text).join(', ');
  const follow = rx.follow_up?.after_days ? `After ${rx.follow_up.after_days} days` : '';

  return (
    <article
      aria-label="Prescription sheet"
      data-testid="rx-paper"
      className="max-w-xl w-full mx-auto bg-light-surface border border-light-outline-variant rounded-lg p-10 flex flex-col gap-gutter-xl"
    >
      <header className="border-b border-light-outline-variant pb-gutter-lg flex items-start justify-between gap-gutter-lg">
        <div className="flex flex-col gap-gutter-xs">
          <h2 className="font-headline text-headline-md text-light-primary">
            {view.clinic.name ?? 'Clinic'}
          </h2>
          {d.full_name ? (
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Dr. {d.full_name.replace(/^dr\.?\s+/i, '')}
              {credentials ? ` · ${credentials}` : ''}
            </p>
          ) : null}
          {d.registration_number ? (
            <p className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
              {d.council ? `${d.council} ` : ''}Reg: {d.registration_number}
            </p>
          ) : null}
        </div>
        <span className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums whitespace-nowrap">
          {dateIn(today)}
        </span>
      </header>

      <div className="flex items-baseline justify-between gap-gutter-lg pb-gutter-md border-b border-light-outline-variant">
        <div className="flex flex-col gap-gutter-xs">
          <span className="font-label text-label-lg text-light-on-surface">
            {patientLine(view.patient)}
          </span>
          {complaints ? (
            <span className="font-body text-body-sm text-light-on-surface-variant">
              C/o: {complaints}
            </span>
          ) : null}
        </div>
        {dx ? (
          <span className="font-body text-body-sm text-light-on-surface-variant text-right">
            Dx: {dx}
            {provisional ? ' (provisional)' : ''}
          </span>
        ) : null}
      </div>

      <div className="flex flex-col gap-gutter-lg">
        <span className="font-label text-label-sm text-light-on-surface-variant tracking-wide">
          Rx
        </span>
        {rx.medications.length === 0 ? (
          <p className="font-body text-body-sm text-light-outline">No medicines yet.</p>
        ) : (
          <ol className="flex flex-col gap-gutter-md">
            {rx.medications.map((m, i) => {
              const days = durationLong(m.duration);
              const parts = [
                m.dose ?? 'Dose pending',
                m.frequency ?? 'Frequency pending',
                sentenceCase(m.instructions),
                days ? (m.duration === 'CONTINUE' ? 'Continue' : days) : 'Days pending',
              ].filter(Boolean);
              const pending = m.dose === null || m.frequency === null || m.duration === null;
              return (
                <li key={i} className="flex items-baseline justify-between gap-gutter-md">
                  <div>
                    <p className="font-label text-label-lg text-light-on-surface">
                      {i + 1}. {m.brand ?? m.generic_salt}
                    </p>
                    {m.brand && m.generic_salt ? (
                      <p className="font-body text-body-sm text-light-on-surface-variant">
                        {m.generic_salt}
                      </p>
                    ) : null}
                  </div>
                  <span
                    className={`font-body text-body-sm tabular-nums text-right ${pending ? 'text-light-outline' : 'text-light-on-surface'}`}
                  >
                    {parts.join(' · ')}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      {tests || advice || follow ? (
        <div className="flex flex-col gap-gutter-xs">
          {tests ? (
            <p className="font-body text-body-sm text-light-on-surface">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                Tests:{' '}
              </span>
              {tests}
            </p>
          ) : null}
          {advice ? (
            <p className="font-body text-body-sm text-light-on-surface">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                Advice:{' '}
              </span>
              {advice}
            </p>
          ) : null}
          {follow ? (
            <p className="font-body text-body-sm text-light-on-surface">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                Follow-up:{' '}
              </span>
              {follow}
            </p>
          ) : null}
        </div>
      ) : null}

      <footer className="flex justify-end pt-gutter-xl">
        <div className="flex flex-col items-end gap-gutter-xs border-t border-light-outline-variant pt-gutter-sm min-w-[160px]">
          <p className="font-label text-label-sm text-light-on-surface">
            {d.full_name ? `Dr. ${d.full_name.replace(/^dr\.?\s+/i, '')}` : 'Doctor'}
          </p>
          <p className="font-body text-body-sm text-light-outline">Signature</p>
        </div>
      </footer>
    </article>
  );
}
