import { useEffect, useState } from 'react';
import { Field, FilledButton, PAGE_ROWS, WordAction, useShowMore } from '@clinic-os/ui';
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
  const [notice, setNotice] = useState<string | null>(null);

  const waiting = submissions.filter((s) => s.status === 'unverified');
  const handled = submissions.filter((s) => s.status !== 'unverified');

  return (
    <section className="min-w-0 flex-1 p-5 print:hidden">
      <h2 className="text-soma-h2">
        Waiting to be confirmed <span className="tabular-nums">({waiting.length})</span>
      </h2>

      {notice && (
        <p role="status" className="py-2 font-semibold">
          {notice}
        </p>
      )}
      {loadFailed && (
        <p role="alert" className="py-2 text-soma-red">
          Could not load check-ins. Trying again shortly.
        </p>
      )}

      {loading ? (
        <p className="py-2 text-soma-muted">Loading check-ins…</p>
      ) : waiting.length === 0 ? (
        !loadFailed && (
          <p className="py-2 text-soma-muted">No one is waiting. New QR check-ins appear here.</p>
        )
      ) : (
        <UnverifiedRows
          items={waiting}
          onDone={async (message) => {
            setNotice(message);
            await onChanged();
          }}
        />
      )}

      {handled.length > 0 && <HandledRows items={handled} />}
    </section>
  );
}

/** The check-ins nobody has confirmed, each opening into the choice of who it is. */
export function UnverifiedRows({
  items,
  onDone,
}: {
  items: QrSubmissionItem[];
  onDone: (message: string) => Promise<void>;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const { shown, hasMore, showMore } = useShowMore(items);
  return (
    <>
      <ul aria-label="QR check-ins to confirm">
        {shown.map((item) => (
          <li key={item.id} className="border-b border-soma-row px-3 py-2">
            <div className="flex flex-wrap items-center gap-x-4">
              <strong className="w-14 shrink-0 font-soma-head text-soma-h2 tabular-nums">
                {item.checkinNumber}
              </strong>
              <div className="min-w-0 flex-1 basis-40">
                <p className="break-words text-soma-lg font-semibold">{item.fullName}</p>
                <p className="text-soma-sm text-soma-muted tabular-nums">
                  {describePerson(item)}
                  {item.symptomChip ? ` · ${item.symptomChip}` : ''}
                </p>
              </div>
              <WordAction
                aria-expanded={openId === item.id}
                onClick={() => setOpenId(openId === item.id ? null : item.id)}
              >
                {openId === item.id ? 'Close' : 'Confirm'}
              </WordAction>
            </div>
            {openId === item.id && (
              <SubmissionReview
                item={item}
                onDone={async (message) => {
                  setOpenId(null);
                  await onDone(message);
                }}
              />
            )}
          </li>
        ))}
      </ul>
      {hasMore && <WordAction onClick={showMore}>Show {PAGE_ROWS} more</WordAction>}
    </>
  );
}

function HandledRows({ items }: { items: QrSubmissionItem[] }) {
  const { shown, hasMore, showMore } = useShowMore(items);
  return (
    <>
      <h2 className="pt-6 text-soma-h2">Done today</h2>
      <ul>
        {shown.map((item) => (
          <li key={item.id} className="flex items-center gap-4 border-b border-soma-row px-3 py-2">
            <span className="w-14 shrink-0 tabular-nums">{item.checkinNumber}</span>
            <span className="min-w-0 flex-1 truncate">{item.patientName ?? item.fullName}</span>
            <span className="text-soma-muted tabular-nums">
              {item.status === 'dismissed'
                ? 'Removed'
                : item.queueToken
                  ? `Token ${item.queueToken}`
                  : 'Confirmed'}
            </span>
          </li>
        ))}
      </ul>
      {hasMore && <WordAction onClick={showMore}>Show {PAGE_ROWS} more</WordAction>}
    </>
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

  const choiceClass = 'flex min-h-[44px] cursor-pointer items-center gap-2.5 md:min-h-[40px]';
  const boxClass = 'size-[19px] shrink-0 accent-soma-pen';

  return (
    <div className="my-2 flex flex-col gap-3 bg-soma-wash p-4">
      <fieldset>
        <legend className="text-soma-sm text-soma-muted">
          Who is this? Ask for their name before you choose.
        </legend>
        {candidates.map((p) => (
          <label key={p.id} className={choiceClass}>
            <input
              type="radio"
              name={`patient-${item.id}`}
              checked={choice === p.id}
              onChange={() => setChoice(p.id)}
              className={boxClass}
            />
            <span className="min-w-0 flex-1 break-words">{p.fullName}</span>
            <span className="text-soma-muted tabular-nums">{describePerson(p)}</span>
          </label>
        ))}
        <label className={choiceClass}>
          <input
            type="radio"
            name={`patient-${item.id}`}
            checked={choice === null}
            onChange={() => setChoice(null)}
            className={boxClass}
          />
          <span>New patient: {item.fullName}</span>
        </label>
      </fieldset>
      <Field
        label="Find another patient by name"
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />

      {(item.requestedWhatsapp || item.requestedAmbient) && (
        <fieldset>
          <legend className="text-soma-sm text-soma-muted">
            Ticked on the phone. Tick again once the patient confirms.
          </legend>
          {item.requestedWhatsapp && (
            <label className={choiceClass}>
              <input
                type="checkbox"
                checked={whatsapp}
                onChange={(e) => setWhatsapp(e.target.checked)}
                className={boxClass}
              />
              Prescription on WhatsApp
            </label>
          )}
          {item.requestedAmbient && (
            <label className={choiceClass}>
              <input
                type="checkbox"
                checked={ambient}
                onChange={(e) => setAmbient(e.target.checked)}
                className={boxClass}
              />
              Voice-assisted notes
            </label>
          )}
        </fieldset>
      )}

      {error && (
        <p role="alert" className="font-semibold text-soma-red">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-6">
        <FilledButton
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
        >
          Add to queue
        </FilledButton>
        <WordAction
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await dismissSubmission(item.id);
              return `${item.checkinNumber} removed.`;
            })
          }
        >
          Remove
        </WordAction>
      </div>
    </div>
  );
}
