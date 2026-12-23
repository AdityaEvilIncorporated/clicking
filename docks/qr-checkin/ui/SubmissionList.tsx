import { useEffect, useState } from 'react';
import {
  confirmSubmission,
  dismissSubmission,
  fetchCandidates,
  type PatientCandidate,
  type QrSubmissionItem,
  type Sex,
} from './api-client';

const SEX_LETTER: Record<Sex, string> = { male: 'M', female: 'F', other: 'O' };

function describePerson(p: { ageYears: number | null; sex: Sex | null; maskedPhone: string }) {
  return [
    p.ageYears === null ? null : `${p.ageYears} yrs`,
    p.sex ? SEX_LETTER[p.sex] : null,
    p.maskedPhone,
  ]
    .filter(Boolean)
    .join(' · ');
}

export interface SubmissionListProps {
  submissions: QrSubmissionItem[];
  loading: boolean;
  loadFailed: boolean;
  onChanged: () => Promise<void>;
}

/** Today's QR check-ins: the ones reception still has to confirm, then the handled ones. */
export function SubmissionList({
  submissions,
  loading,
  loadFailed,
  onChanged,
}: SubmissionListProps) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const waiting = submissions.filter((s) => s.status === 'unverified');
  const handled = submissions.filter((s) => s.status !== 'unverified');

  return (
    <section className="lg:col-span-7 bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col gap-gutter-md print:hidden">
      <div className="flex items-center justify-between">
        <h2 className="font-title text-title-md text-light-on-surface">Waiting to be confirmed</h2>
        <span className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
          {waiting.length}
        </span>
      </div>

      {notice && (
        <p role="status" className="font-body text-body-sm text-light-on-surface">
          {notice}
        </p>
      )}
      {loadFailed && (
        <p role="alert" className="font-body text-body-sm text-on-safety-red-bg">
          Could not load check-ins. Trying again shortly.
        </p>
      )}

      {loading ? (
        <p className="font-body text-body-sm text-light-on-surface-variant">Loading check-ins…</p>
      ) : waiting.length === 0 ? (
        !loadFailed && (
          <p className="font-body text-body-sm text-light-on-surface-variant">
            No one is waiting. New QR check-ins appear here.
          </p>
        )
      ) : (
        <ul className="divide-y divide-light-outline-variant">
          {waiting.map((item) => (
            <li key={item.id} className="py-gutter-md flex flex-col gap-gutter-md">
              <div className="flex items-center gap-gutter-md">
                <span className="font-mono text-mono-sm font-semibold text-light-primary tabular-nums">
                  {item.checkinNumber}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="font-body text-body-md text-light-on-surface truncate">
                    {item.fullName}
                  </div>
                  <div className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
                    {describePerson(item)}
                    {item.symptomChip ? ` · ${item.symptomChip}` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  aria-expanded={openId === item.id}
                  onClick={() => setOpenId(openId === item.id ? null : item.id)}
                  className="min-h-[40px] px-gutter-md rounded border border-light-outline-variant bg-light-surface text-light-on-surface hover:bg-light-surface-container font-label text-label-sm"
                >
                  {openId === item.id ? 'Close' : 'Confirm'}
                </button>
              </div>
              {openId === item.id && (
                <SubmissionReview
                  item={item}
                  onDone={async (message) => {
                    setOpenId(null);
                    setNotice(message);
                    await onChanged();
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      )}

      {handled.length > 0 && (
        <>
          <h2 className="font-title text-title-md text-light-on-surface pt-gutter-md border-t border-light-outline-variant">
            Done today
          </h2>
          <ul className="flex flex-col gap-gutter-sm font-body text-body-sm text-light-on-surface-variant">
            {handled.map((item) => (
              <li key={item.id} className="flex items-center gap-gutter-md">
                <span className="font-mono text-mono-sm tabular-nums">{item.checkinNumber}</span>
                <span className="flex-1 min-w-0 truncate text-light-on-surface">
                  {item.patientName ?? item.fullName}
                </span>
                <span className="tabular-nums">
                  {item.status === 'dismissed'
                    ? 'Removed'
                    : item.queueToken
                      ? `Token ${item.queueToken}`
                      : 'Confirmed'}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export interface SubmissionReviewProps {
  item: QrSubmissionItem;
  onDone: (message: string) => Promise<void>;
  /** Preloaded matches for tests. */
  initialCandidates?: PatientCandidate[];
}

/** Reception decides who this is, and which of the ticked consents the patient really gives. */
export function SubmissionReview({ item, onDone, initialCandidates }: SubmissionReviewProps) {
  const [candidates, setCandidates] = useState<PatientCandidate[]>(initialCandidates ?? []);
  const [query, setQuery] = useState('');
  // undefined = not decided yet, null = new patient. Nothing is preselected on purpose.
  const [choice, setChoice] = useState<string | null | undefined>(undefined);
  const [whatsapp, setWhatsapp] = useState(false);
  const [ambient, setAmbient] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(
      () => {
        fetchCandidates(item.id, query)
          .then((found) => {
            if (!active) return;
            setCandidates(found);
            // Never keep a chosen patient who is no longer on screen.
            setChoice((prev) =>
              typeof prev === 'string' && !found.some((p) => p.id === prev) ? undefined : prev,
            );
          })
          .catch(() => {
            if (active) setError('Could not load matching patients.');
          });
      },
      query ? 250 : 0,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [item.id, query]);

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setError(null);
    let message: string;
    try {
      message = await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
      setBusy(false);
      return;
    }
    await onDone(message);
  }

  const radioClass =
    'flex items-center gap-gutter-sm min-h-[44px] px-gutter-md rounded border border-light-outline-variant cursor-pointer font-body text-body-sm text-light-on-surface';

  return (
    <div className="flex flex-col gap-gutter-md rounded-lg bg-light-surface-container p-gutter-md">
      <fieldset className="flex flex-col gap-gutter-xs">
        <legend className="font-label text-label-sm text-light-on-surface-variant pb-gutter-xs">
          Who is this? Ask for their name before you choose.
        </legend>
        {candidates.map((p) => (
          <label key={p.id} className={`${radioClass} bg-light-surface`}>
            <input
              type="radio"
              name={`patient-${item.id}`}
              checked={choice === p.id}
              onChange={() => setChoice(p.id)}
            />
            <span className="flex-1 min-w-0 truncate">{p.fullName}</span>
            <span className="text-light-on-surface-variant tabular-nums">{describePerson(p)}</span>
          </label>
        ))}
        <label className={`${radioClass} bg-light-surface`}>
          <input
            type="radio"
            name={`patient-${item.id}`}
            checked={choice === null}
            onChange={() => setChoice(null)}
          />
          <span>New patient: {item.fullName}</span>
        </label>
      </fieldset>
      <input
        type="search"
        aria-label="Find another patient by name"
        placeholder="Find another patient by name"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        className="min-h-[40px] px-gutter-md rounded border border-light-outline-variant bg-light-surface font-body text-body-sm"
      />

      {(item.requestedWhatsapp || item.requestedAmbient) && (
        <fieldset className="flex flex-col gap-gutter-xs font-body text-body-sm text-light-on-surface">
          <legend className="font-label text-label-sm text-light-on-surface-variant pb-gutter-xs">
            Ticked on the phone. Tick again once the patient confirms.
          </legend>
          {item.requestedWhatsapp && (
            <label className="flex items-center gap-gutter-sm">
              <input
                type="checkbox"
                checked={whatsapp}
                onChange={(e) => setWhatsapp(e.target.checked)}
              />
              Prescription on WhatsApp
            </label>
          )}
          {item.requestedAmbient && (
            <label className="flex items-center gap-gutter-sm">
              <input
                type="checkbox"
                checked={ambient}
                onChange={(e) => setAmbient(e.target.checked)}
              />
              Voice-assisted notes
            </label>
          )}
        </fieldset>
      )}

      {error && (
        <p role="alert" className="font-body text-body-sm text-on-safety-red-bg">
          {error}
        </p>
      )}

      <div className="flex items-center gap-gutter-sm">
        <button
          type="button"
          disabled={busy || choice === undefined}
          onClick={() => {
            if (choice === undefined) return;
            void run(async () => {
              const token = await confirmSubmission(item.id, {
                patientId: choice,
                consentWhatsapp: whatsapp,
                consentAmbient: ambient,
              });
              return `${item.checkinNumber} is now token ${token}. Tell the patient their new number.`;
            });
          }}
          className="min-h-[40px] px-gutter-md rounded bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover disabled:opacity-50 font-label text-label-sm"
        >
          Add to queue
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await dismissSubmission(item.id);
              return `${item.checkinNumber} removed.`;
            })
          }
          className="min-h-[40px] px-gutter-md rounded font-label text-label-sm text-light-on-surface-variant hover:underline"
        >
          Remove
        </button>
      </div>
    </div>
  );
}
