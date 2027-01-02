import {
  AgreementText,
  Field,
  FilledButton,
  MessageLine,
  SkeletonRows,
  WordAction,
} from '@clinic-os/ui';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  agree,
  AgreementChangedError,
  emailAgreementCopy,
  fetchAgreement,
  type AgreedAgreementDto,
  type AgreementDto,
  type OpenAgreementDto,
} from '../lib/agreement-api';
import type { InviteMail } from '../lib/clinic-api';
import { PaySection } from '../settings/PaySection';

const time = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

const mailWords = (mail: InviteMail, email: string): string =>
  ({
    sent: `A copy is on its way to ${email}.`,
    wait: 'A copy was sent less than a minute ago. Wait a minute, then try again.',
    limit: 'No more copies can be emailed. You can print this page.',
    not_set_up:
      'No copy was emailed, because email is not switched on yet. You can print this page.',
    failed: `The copy to ${email} was not sent. Try again in a minute, or print this page.`,
  })[mail];

/** A box that starts empty. Nothing is ever ticked for the person. */
function Box({
  words,
  ticked,
  onChange,
}: {
  words: string;
  ticked: boolean;
  onChange: (ticked: boolean) => void;
}) {
  return (
    <label className="flex min-h-[44px] cursor-pointer items-start gap-3 py-2">
      <input
        type="checkbox"
        className="mt-0.5 h-5 w-5 shrink-0 accent-soma-pen"
        checked={ticked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{words}</span>
    </label>
  );
}

function AgreeForm({
  open,
  fullName,
  onAgreed,
  onChanged,
}: {
  open: OpenAgreementDto;
  fullName: string;
  onAgreed: (agreed: AgreedAgreementDto, mail: InviteMail, payFirst: boolean) => void;
  onChanged: (words: string) => void;
}) {
  const { document: doc } = open;
  const [name, setName] = useState(fullName);
  const [address, setAddress] = useState(
    (open.clinic_address ?? '').trim().replace(/\s*\n\s*/g, ', '),
  );
  const [read, setRead] = useState(false);
  const [voice, setVoice] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nameError = name.trim().length < 2 ? 'Write your full name' : null;
  const addressError = address.trim().length < 5 ? 'Write the clinic’s address' : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (nameError || addressError || !read) return;
    setBusy(true);
    setError(null);
    try {
      const { agreed, mail, pay_first } = await agree({
        request_id: open.request_id,
        sha256: open.sha256,
        full_name: name.trim(),
        clinic_address: address.trim(),
        agree: true,
        voice_outside_india: doc.voice ? voice : null,
      });
      onAgreed(agreed, mail, pay_first === true);
    } catch (err) {
      if (err instanceof AgreementChangedError) return onChanged(err.message);
      setError(err instanceof Error ? err.message : 'Your agreement was not saved. Try again.');
      setBusy(false);
    }
  }

  return (
    <form
      aria-label="Agree"
      noValidate
      onSubmit={(e) => void submit(e)}
      className="flex flex-col gap-4 bg-soma-band p-4 sm:p-6"
    >
      <h2 className="text-soma-h2 font-semibold">Agree for your clinic</h2>
      <Field
        label="Your full name"
        autoComplete="name"
        maxLength={120}
        value={name}
        onChange={(e) => setName(e.target.value)}
        {...(tried && nameError ? { error: nameError } : {})}
      />
      <Field
        label="Clinic address"
        maxLength={240}
        value={address}
        onChange={(e) => setAddress(e.target.value)}
        {...(tried && addressError ? { error: addressError } : {})}
      />
      <Box words={doc.statement} ticked={read} onChange={setRead} />
      {tried && !read ? (
        <p role="alert" className="text-soma-sm font-semibold text-soma-red">
          Tick this box to agree.
        </p>
      ) : null}
      {doc.voice ? <Box words={doc.voice} ticked={voice} onChange={setVoice} /> : null}
      {error ? <MessageLine tone="danger" lead={error} /> : null}
      <div>
        <FilledButton type="submit" busy={busy} busyLabel="Saving">
          I agree
        </FilledButton>
      </div>
    </form>
  );
}

function AgreedCopy({
  agreed,
  justNow,
  payFirst = false,
  onContinue,
}: {
  agreed: AgreedAgreementDto;
  /** What happened to the emailed copy. null: this agreement is from an earlier visit. */
  justNow: InviteMail | null;
  /** The clinic opens with its first payment, which comes next. */
  payFirst?: boolean;
  onContinue: () => void;
}) {
  const [mail, setMail] = useState<InviteMail | null>(justNow);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      setMail((await emailAgreementCopy()).mail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The copy was not sent. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const { document: doc } = agreed;
  return (
    <>
      <div className="flex flex-col gap-3">
        <h1 className="font-soma-head text-soma-title">
          {justNow ? 'Thank you. You have agreed.' : 'Your agreement with AnAtom'}
        </h1>
        <p>
          {agreed.full_name} agreed on {time.format(new Date(agreed.agreed_at))}, signed in as{' '}
          {agreed.email}.
        </p>
        {mail ? <p role="status">{mailWords(mail, agreed.email)}</p> : null}
        {error ? <MessageLine tone="danger" lead={error} /> : null}
        {payFirst ? (
          <div className="flex flex-col items-start gap-3 print:hidden">
            <p>Next is your first payment. Soma opens when it is in.</p>
            <FilledButton onClick={onContinue}>Continue to payment</FilledButton>
          </div>
        ) : null}
        <div className="flex flex-wrap gap-x-6 print:hidden">
          {payFirst ? null : (
            <WordAction onClick={onContinue}>{justNow ? 'Continue to Soma' : 'Back'}</WordAction>
          )}
          <WordAction busy={busy} busyLabel="Sending" onClick={() => void send()}>
            Email me a copy
          </WordAction>
          <WordAction onClick={() => window.print()}>Print</WordAction>
        </div>
      </div>
      {justNow && !payFirst ? (
        <div className="bg-soma-wash p-4 empty:hidden sm:p-6 print:hidden">
          <PaySection />
        </div>
      ) : null}
      <div className="flex flex-col gap-3">
        <h2 className="font-soma-head text-soma-title">{doc.title}</h2>
        <p className="text-soma-muted">Version {doc.version}</p>
      </div>
      <AgreementText parts={[...doc.first, ...doc.terms]} />
      <AgreementText
        parts={[
          {
            title: 'What was agreed',
            blocks: [
              {
                rows: [
                  ['Agreed by', agreed.full_name],
                  ['Email', agreed.email],
                  ['Clinic address', agreed.clinic_address],
                  ['On', `${time.format(new Date(agreed.agreed_at))} (IST)`],
                  ...(agreed.voice_outside_india === null
                    ? []
                    : ([
                        [
                          'Voice features may use Google outside India',
                          agreed.voice_outside_india ? 'Yes' : 'No',
                        ],
                      ] as [string, string][])),
                ],
              },
            ],
          },
        ]}
      />
      <p className="break-all text-soma-sm text-soma-muted">
        Fingerprint of this text: {agreed.sha256}
      </p>
    </>
  );
}

export interface AgreementPageProps {
  /** Leaves this page after agreeing, or after reading the copy. */
  onContinue: () => void;
  /** Missing when nobody can work before the owner has agreed. */
  onLater?: () => void;
  onSignOut?: () => void;
  /** The way to the person's other clinics, shown with "Sign out". */
  otherClinics?: ReactNode;
}

/** The clinic's owner reads the price and the terms, agrees, and then sees the bill (T-182). */
export function AgreementPage({
  onContinue,
  onLater,
  onSignOut,
  otherClinics,
}: AgreementPageProps) {
  const [data, setData] = useState<AgreementDto | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [changed, setChanged] = useState<string | null>(null);
  const [done, setDone] = useState<{
    agreed: AgreedAgreementDto;
    mail: InviteMail;
    payFirst: boolean;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    fetchAgreement().then(
      (next) => {
        if (!cancelled) setData(next);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const content = () => {
    if (done)
      return (
        <AgreedCopy
          agreed={done.agreed}
          justNow={done.mail}
          payFirst={done.payFirst}
          onContinue={onContinue}
        />
      );
    if (failed) {
      return (
        <MessageLine tone="danger" lead="The agreement did not load.">
          <WordAction onClick={() => setAttempt((n) => n + 1)}>Try again</WordAction>
        </MessageLine>
      );
    }
    if (!data) return <SkeletonRows label="Loading the agreement" rows={6} />;
    const { open, agreed, me } = data;
    if (!open) {
      return agreed ? (
        <AgreedCopy agreed={agreed} justNow={null} onContinue={onContinue} />
      ) : (
        <>
          <p>There is no agreement to read here yet.</p>
          <div>
            <WordAction onClick={onContinue}>Back</WordAction>
          </div>
        </>
      );
    }
    return (
      <>
        {changed ? <MessageLine tone="warn" lead={changed} /> : null}
        <div className="flex flex-col gap-3">
          <h1 className="font-soma-head text-soma-title">{open.document.title}</h1>
          <p>
            Read this, then agree at the bottom of the page. You get a copy at {me.email}.{' '}
            {open.must_agree_first ? 'Your team can start when you have agreed.' : ''}
          </p>
          {onLater ? (
            <div>
              <WordAction onClick={onLater}>Not now</WordAction>
            </div>
          ) : null}
        </div>
        <div className="bg-soma-wash p-4 sm:p-6">
          <AgreementText parts={open.document.first} />
        </div>
        <AgreementText parts={open.document.terms} />
        <p className="text-soma-sm text-soma-muted">Version {open.document.version}</p>
        <AgreeForm
          key={open.sha256}
          open={open}
          fullName={me.full_name}
          onAgreed={(a, mail, payFirst) => {
            setDone({ agreed: a, mail, payFirst });
            window.scrollTo(0, 0);
          }}
          onChanged={(words) => {
            setChanged(words);
            setAttempt((n) => n + 1);
            window.scrollTo(0, 0);
          }}
        />
      </>
    );
  };

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-7 bg-white p-4 font-soma text-soma-md text-soma-ink sm:p-8">
      {content()}
      {onSignOut ? (
        <div className="flex flex-col items-start gap-3 print:hidden">
          {otherClinics}
          <WordAction onClick={onSignOut}>Sign out</WordAction>
        </div>
      ) : null}
    </main>
  );
}
