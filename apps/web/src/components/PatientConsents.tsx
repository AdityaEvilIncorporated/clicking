import {
  AskedConsentSchema,
  CONSENT_ANSWERS,
  CONSENT_NOTICES,
  CONSENT_NOTICE_VERSION,
  consentStanding,
  describeConsent,
  formatConsentDate,
  type AskedConsent,
  type ConsentAnswer,
  type Language,
} from '@clinic-os/schemas';
import {
  Choice,
  FilledButton,
  MessageLine,
  PAGE_ROWS,
  SkeletonRows,
  WordAction,
  useShowMore,
} from '@clinic-os/ui';
import { useCallback, useEffect, useRef, useState } from 'react';

export interface ConsentRow extends ConsentAnswer {
  id: string;
  purpose: AskedConsent;
  recorded_by_name: string | null;
}

const WORDS = {
  en: {
    languageLabel: 'Language',
    names: { ambient_recording: 'Voice recording', whatsapp_rx: 'WhatsApp' },
    english: 'English',
    hindi: 'Hindi',
    notice: 'notice',
    by: (name: string) => `recorded by ${name}`,
    someone: 'someone no longer on the staff list',
    withdraw: 'Withdraw',
    ask: 'Ask now',
    cancel: 'Cancel',
    show: 'Show this to the patient, or read it out:',
    agreed: 'Agreed',
    refused: 'Said no',
    history: 'Every answer',
    more: `Show ${PAGE_ROWS} more`,
    loading: 'Loading consent',
    retry: 'Try again',
    loadFailed: 'Could not load consent.',
    saveFailed: 'Not saved. Check what is shown here, then try again.',
    stale: 'The notice has changed. Reload the page, then ask again.',
    stopped: 'Saved. A recording that is running now stops, and its audio is deleted.',
    saved: 'Saved.',
  },
  hi: {
    languageLabel: 'भाषा',
    names: { ambient_recording: 'आवाज़ रिकॉर्डिंग', whatsapp_rx: 'WhatsApp' },
    english: 'अंग्रेज़ी',
    hindi: 'हिन्दी',
    notice: 'सूचना',
    by: (name: string) => `दर्ज किया: ${name}`,
    someone: 'नाम स्टाफ़ सूची में नहीं है',
    withdraw: 'सहमति वापस लें',
    ask: 'अभी पूछें',
    cancel: 'रद्द करें',
    show: 'यह मरीज़ को दिखाएँ या पढ़कर सुनाएँ:',
    agreed: 'सहमति दी',
    refused: 'मना किया',
    history: 'सभी जवाब',
    more: `${PAGE_ROWS} और दिखाएँ`,
    loading: 'सहमति लोड हो रही है',
    retry: 'फिर कोशिश करें',
    loadFailed: 'सहमति लोड नहीं हो सकी।',
    saveFailed: 'सहेजा नहीं गया। यहाँ दिख रही जानकारी जाँचें, फिर कोशिश करें।',
    stale: 'सूचना बदल गई है। पेज फिर से खोलें, फिर पूछें।',
    stopped: 'सहेजा गया। अभी चल रही रिकॉर्डिंग रुक जाएगी और उसका ऑडियो हटा दिया जाएगा।',
    saved: 'सहेजा गया।',
  },
} as const;

type Words = (typeof WORDS)[Language];

/** Language, notice version and who recorded it. */
function details(row: ConsentRow, words: Words): string {
  return [
    row.language === 'hi' ? words.hindi : words.english,
    `${words.notice} ${row.notice_version}`,
    words.by(row.recorded_by_name ?? words.someone),
  ].join(' · ');
}

function History({ rows, language }: { rows: readonly ConsentRow[]; language: Language }) {
  const words = WORDS[language];
  const { shown, hasMore, showMore } = useShowMore(rows);
  return (
    <section>
      <h3 className="text-soma-h2 font-semibold">{words.history}</h3>
      <ul>
        {shown.map((row) => (
          <li key={row.id} className="border-b border-soma-row py-2">
            {words.names[row.purpose]}: {row.granted ? words.agreed : words.refused},{' '}
            {formatConsentDate(row.recorded_at, language)}
            <span className="block break-words text-soma-sm text-soma-muted">
              {details(row, words)}
            </span>
          </li>
        ))}
      </ul>
      {hasMore && <WordAction onClick={showMore}>{words.more}</WordAction>}
    </section>
  );
}

/** What a patient agreed to: see it, take it back, or ask again (T-093). */
export function PatientConsents({ patientId, offline }: { patientId: string; offline: boolean }) {
  const [rows, setRows] = useState<ConsentRow[] | null>(null);
  const [language, setLanguage] = useState<Language>('en');
  const [asking, setAsking] = useState<AskedConsent | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<'loadFailed' | 'saveFailed' | 'stale' | null>(null);
  const [done, setDone] = useState<'saved' | 'stopped' | null>(null);
  const sending = useRef(false);
  const words = WORDS[language];
  const url = `/api/patients/${encodeURIComponent(patientId)}/consents`;

  const load = useCallback(async () => {
    try {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) throw new Error('load failed');
      const body = (await res.json()) as { consents: ConsentRow[] };
      setRows(body.consents);
      setFailure((f) => (f === 'loadFailed' ? null : f));
    } catch {
      // Never leave an old answer on screen as if it were the latest.
      setRows(null);
      setFailure('loadFailed');
    }
  }, [url]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (
    purpose: AskedConsent,
    granted: boolean,
    shown: { language: Language; notice_version: string },
  ) => {
    // Pressed twice is still one answer.
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailure(null);
    setDone(null);
    try {
      const res = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          purpose,
          granted,
          language: shown.language,
          notice_version: shown.notice_version,
        }),
      });
      if (res.ok) {
        setAsking(null);
        setDone(purpose === 'ambient_recording' && !granted ? 'stopped' : 'saved');
      } else {
        setFailure(res.status === 409 ? 'stale' : 'saveFailed');
      }
    } catch {
      setFailure('saveFailed');
    }
    // Also after a failure: the answer may have been saved before the connection broke.
    await load();
    setBusy(false);
    sending.current = false;
  };

  return (
    <div lang={language} className="flex flex-col gap-4 print:hidden">
      <Choice
        label={words.languageLabel}
        options={[
          { value: 'en', label: 'English' },
          { value: 'hi', label: 'हिन्दी' },
        ]}
        value={language}
        onChange={setLanguage}
      />
      {failure ? (
        <MessageLine tone="danger" lead={words[failure]}>
          {failure === 'loadFailed' && (
            <WordAction onClick={() => void load()}>{words.retry}</WordAction>
          )}
        </MessageLine>
      ) : null}
      {done && !failure ? <MessageLine lead={words[done]} /> : null}

      {rows === null ? (
        failure === 'loadFailed' ? null : (
          <SkeletonRows rows={2} label={words.loading} />
        )
      ) : (
        <>
          {AskedConsentSchema.options.map((purpose) => {
            const latest = rows.find((row) => row.purpose === purpose);
            const notice = CONSENT_NOTICES[language];
            return (
              <section key={purpose} aria-label={words.names[purpose]}>
                <h3 className="text-soma-h2 font-semibold">{words.names[purpose]}</h3>
                <p>{describeConsent(latest, language)}</p>
                {latest && (
                  <p className="break-words text-soma-sm text-soma-muted">
                    {details(latest, words)}
                  </p>
                )}
                {latest && consentStanding(latest) === 'agreed' ? (
                  <WordAction
                    disabled={busy || offline}
                    onClick={() => void save(purpose, false, latest)}
                  >
                    {words.withdraw}
                  </WordAction>
                ) : asking === purpose ? (
                  <div className="flex flex-col gap-2 bg-soma-band p-3">
                    <p className="text-soma-sm text-soma-muted">{words.show}</p>
                    <p className="font-semibold">{notice[purpose]}</p>
                    {purpose === 'ambient_recording' && <p>{notice.without_recording}</p>}
                    <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                      {([true, false] as const).map((granted) => {
                        const Answer = granted ? FilledButton : WordAction;
                        return (
                          <Answer
                            key={String(granted)}
                            disabled={busy || offline}
                            onClick={() =>
                              void save(purpose, granted, {
                                language,
                                notice_version: CONSENT_NOTICE_VERSION,
                              })
                            }
                          >
                            {CONSENT_ANSWERS[language][granted ? 'yes' : 'no']}
                          </Answer>
                        );
                      })}
                      <WordAction disabled={busy} onClick={() => setAsking(null)}>
                        {words.cancel}
                      </WordAction>
                    </div>
                  </div>
                ) : (
                  <WordAction
                    disabled={busy || offline}
                    onClick={() => {
                      setDone(null);
                      setAsking(purpose);
                    }}
                  >
                    {words.ask}
                  </WordAction>
                )}
              </section>
            );
          })}
          {rows.length > 0 && <History rows={rows} language={language} />}
        </>
      )}
    </div>
  );
}
