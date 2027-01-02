import { useCallback, useState, type FormEvent, type ReactNode } from 'react';
import {
  AgreementText,
  Choice,
  Field,
  FilledButton,
  SkeletonRows,
  WordAction,
} from '@clinic-os/ui';
import { Facts, Heading, Problem, Saved } from '../../components/bits';
import {
  askClinicToAgree,
  getClinicAgreement,
  saveAgreementDetails,
  takeAgreementBack,
  type AdminClinicAgreement,
  type AgreementDetails,
  type AgreementDocument,
  type AgreementTerms,
} from '../../lib/admin-api';
import { useLoad } from '../../lib/use-load';

const time = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
const at = (iso: string) => time.format(new Date(iso));

const EMPTY: AgreementDetails = {
  owner_name: '',
  address: '',
  contact_number: '',
  email: '',
  courts: '',
  support_hours: 'Monday to Saturday, 9 am to 7 pm',
  gstin: null,
};
const LABELS: [keyof AgreementDetails, string][] = [
  ['owner_name', 'Full name of AnAtom’s owner'],
  ['address', 'Address'],
  ['contact_number', 'Phone'],
  ['email', 'Email'],
  ['courts', 'Courts that decide a dispute, for example a city'],
  ['support_hours', 'Support hours'],
  ['gstin', 'GSTIN (empty = not registered)'],
];

function DetailsForm({
  details,
  onSaved,
  onClose,
}: {
  details: AgreementDetails | null;
  onSaved: () => Promise<void>;
  onClose?: () => void;
}) {
  const [form, setForm] = useState(details ?? EMPTY);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (LABELS.some(([key]) => key !== 'gstin' && !form[key]?.trim())) {
      setProblem('Fill in everything except the GSTIN.');
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await saveAgreementDetails({
        ...form,
        gstin: form.gstin?.trim().toUpperCase() || null,
      });
      await onSaved();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not save');
      setBusy(false);
    }
  }

  return (
    <form
      aria-label="AnAtom’s details"
      noValidate
      onSubmit={(e) => void save(e)}
      className="flex flex-col gap-4 bg-soma-band p-4"
    >
      <p>
        <strong className="font-semibold">AnAtom’s details.</strong> They are in every clinic’s
        agreement, so you fill them in once.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        {LABELS.map(([key, label]) => (
          <Field
            key={key}
            label={label}
            value={form[key] ?? ''}
            onChange={(e) => setForm({ ...form, [key]: e.target.value })}
          />
        ))}
      </div>
      <Problem text={problem} />
      <div className="flex flex-wrap items-center gap-6">
        <FilledButton type="submit" busy={busy} busyLabel="Saving">
          Save details
        </FilledButton>
        {onClose ? <WordAction onClick={onClose}>Cancel</WordAction> : null}
      </div>
    </form>
  );
}

const Reading = ({ doc, children }: { doc: AgreementDocument; children?: ReactNode }) => (
  <div className="flex flex-col gap-6 bg-white p-4">
    <p className="text-soma-lg font-semibold">{doc.title}</p>
    <AgreementText parts={[...doc.first, ...doc.terms]} />
    <p>Box to tick: {doc.statement}</p>
    {doc.voice ? <p>Second box, which may stay empty: {doc.voice}</p> : null}
    <p className="text-soma-sm text-soma-muted">Version {doc.version}</p>
    {children}
  </div>
);

/** Asks the clinic's owner to agree to the deal above, and shows what was agreed (T-182). */
export function AgreementSection({ clinicId }: { clinicId: string }) {
  /** null: what the clinic was asked with, or the usual ones. */
  const [terms, setTerms] = useState<AgreementTerms | null>(null);
  const loaded = useLoad(useCallback(() => getClinicAgreement(clinicId, terms), [clinicId, terms]));
  const [months, setMonths] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [reading, setReading] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const data: AdminClinicAgreement | null = loaded.data;
  if (!data) {
    return (
      <section aria-label="Agreement" className="flex flex-col gap-4 bg-soma-wash p-4">
        <Heading>Agreement</Heading>
        {loaded.failed ? (
          <Problem text="Could not load the agreement." onRetry={() => void loaded.reload()} />
        ) : (
          <SkeletonRows label="Loading the agreement" rows={3} />
        )}
      </section>
    );
  }

  const { request } = data;
  const last = data.agreed[0];
  const chosen: AgreementTerms = terms ?? {
    price_fixed_months: request?.price_fixed_months ?? 12,
    medicine_details_signed: request?.medicine_details_signed ?? false,
  };
  const monthsText = months ?? String(chosen.price_fixed_months);
  const monthsOk =
    /^\d{1,2}$/.test(monthsText) && Number(monthsText) >= 1 && Number(monthsText) <= 60;
  const needed = !last || data.deal_changed;

  async function act(work: () => Promise<unknown>, words: string) {
    setBusy(true);
    setProblem(null);
    setSaved(null);
    try {
      await work();
      setTerms(null);
      setMonths(null);
      setSaved(words);
      await loaded.reload();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  const state = request
    ? `Waiting for the clinic’s owner since ${at(request.asked_at)}. ${
        data.first
          ? 'Nobody can use the clinic until the owner has agreed and paid.'
          : 'The clinic keeps working meanwhile.'
      }`
    : last
      ? data.deal_changed
        ? 'The deal was saved again after the owner agreed. If the price or features changed, ask again.'
        : 'The owner has agreed to this deal.'
      : data.to_open
        ? 'The clinic’s owner added it, and it is closed. Save its price above, then ask. It opens when they have agreed and paid.'
        : data.first
          ? 'Not asked yet. Ask before the owner signs in for the first time: the clinic then opens when they have agreed and paid.'
          : 'Not asked yet. This clinic already has an owner, so it keeps working while they read.';

  return (
    <section aria-label="Agreement" className="flex flex-col gap-4 bg-soma-wash p-4">
      <Heading
        action={
          data.details && !editing ? (
            <WordAction onClick={() => setEditing(true)}>Change AnAtom’s details</WordAction>
          ) : null
        }
      >
        Agreement
      </Heading>
      <Saved text={saved} onClose={() => setSaved(null)} />
      <p>{state}</p>

      {!data.details || editing ? (
        <DetailsForm
          details={data.details}
          onSaved={async () => {
            setEditing(false);
            await loaded.reload();
          }}
          {...(data.details ? { onClose: () => setEditing(false) } : {})}
        />
      ) : null}
      {data.missing === 'price' ? <p>Fill in and save the price above first.</p> : null}

      {data.missing === null ? (
        <>
          <div className="flex flex-wrap items-end gap-x-8 gap-y-4">
            <Field
              label="Months the price stays the same"
              inputMode="numeric"
              className="w-60"
              value={monthsText}
              {...(monthsOk ? {} : { error: 'From 1 to 60' })}
              onChange={(e) => {
                const text = e.target.value;
                setMonths(text);
                if (/^\d{1,2}$/.test(text) && Number(text) >= 1 && Number(text) <= 60) {
                  setTerms({ ...chosen, price_fixed_months: Number(text) });
                }
              }}
            />
            <Choice
              label="Has a pharmacist signed the medicine details?"
              options={[
                { value: 'no', label: 'No' },
                { value: 'yes', label: 'Yes' },
              ]}
              value={chosen.medicine_details_signed ? 'yes' : 'no'}
              onChange={(v) => setTerms({ ...chosen, medicine_details_signed: v === 'yes' })}
            />
          </div>
          <div className="flex flex-wrap items-center gap-6">
            {!request || terms ? (
              needed || terms ? (
                <FilledButton
                  busy={busy}
                  busyLabel="Asking"
                  disabled={!monthsOk || !data.preview}
                  onClick={() =>
                    void act(
                      () => askClinicToAgree(clinicId, chosen),
                      'Asked. The owner sees the agreement when they next open Soma.',
                    )
                  }
                >
                  {request ? 'Ask again with these' : 'Ask the owner to agree'}
                </FilledButton>
              ) : (
                <WordAction
                  busy={busy}
                  onClick={() =>
                    void act(
                      () => askClinicToAgree(clinicId, chosen),
                      'Asked. The owner sees the agreement when they next open Soma.',
                    )
                  }
                >
                  Ask again
                </WordAction>
              )
            ) : null}
            <WordAction onClick={() => setReading(reading === 'preview' ? null : 'preview')}>
              {reading === 'preview' ? 'Close the preview' : 'Read what the owner sees'}
            </WordAction>
            {request ? (
              <WordAction
                disabled={busy}
                onClick={() =>
                  void act(
                    () => takeAgreementBack(clinicId),
                    data.to_open
                      ? 'Taken back. The clinic stays closed until you ask again and the owner agrees.'
                      : 'Taken back. The owner is not asked now.',
                  )
                }
              >
                Take it back
              </WordAction>
            ) : null}
          </div>
          {reading === 'preview' && data.preview ? <Reading doc={data.preview} /> : null}
        </>
      ) : null}
      <Problem text={problem} />

      {data.agreed.map((a) => (
        <div key={a.id} className="flex flex-col gap-2 border-t border-soma-line pt-3">
          <p>
            <strong className="font-semibold">
              {a.full_name} agreed on {at(a.agreed_at)}.
            </strong>{' '}
            {a.copy_emailed_at
              ? `Copy emailed on ${at(a.copy_emailed_at)}.`
              : 'No copy emailed yet.'}
          </p>
          <div>
            <WordAction onClick={() => setReading(reading === a.id ? null : a.id)}>
              {reading === a.id ? 'Close the record' : 'Open the record'}
            </WordAction>
          </div>
          {reading === a.id ? (
            <Reading doc={a.document}>
              <Facts
                label="Record"
                items={[
                  ['Name', a.full_name],
                  ['Email, checked with a code', a.email],
                  ['Clinic address', a.clinic_address],
                  ...(a.voice_outside_india === null
                    ? []
                    : ([
                        [
                          'Voice through Google outside India',
                          a.voice_outside_india ? 'Yes' : 'No',
                        ],
                      ] as const)),
                  ['Internet address', a.ip_address ?? 'Not known'],
                  ['Browser', a.browser ?? 'Not known'],
                  ['Fingerprint of the text', <span className="break-all">{a.sha256}</span>],
                ]}
              />
            </Reading>
          ) : null}
        </div>
      ))}
    </section>
  );
}
