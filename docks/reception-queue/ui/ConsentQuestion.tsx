import {
  CONSENT_ANSWERS,
  CONSENT_NOTICES,
  describeConsent,
  type AskedConsent,
  type ConsentAnswer,
  type Language,
} from '@clinic-os/schemas';
import { Choice, WordAction } from '@clinic-os/ui';
import { useId } from 'react';

/** What staff ask, in a few words. The notice below it is what the patient agrees to. */
const ASK: Record<Language, Record<AskedConsent, string>> = {
  en: { ambient_recording: 'Record the visit?', whatsapp_rx: 'Send on WhatsApp?' },
  hi: { ambient_recording: 'रिकॉर्डिंग?', whatsapp_rx: 'WhatsApp?' },
};

export interface ConsentQuestionProps {
  purpose: AskedConsent;
  language: Language;
  /** What the patient said last time, if ever. */
  before: ConsentAnswer | null | undefined;
  /** null: not answered now. Nothing is ever chosen for the patient. */
  answer: boolean | null;
  onAnswer: (answer: boolean | null) => void;
}

/** One consent at check-in: a short question with its answers, and the exact notice under it. */
export function ConsentQuestion({
  purpose,
  language,
  before,
  answer,
  onAnswer,
}: ConsentQuestionProps) {
  const noticeId = useId();
  const words = CONSENT_ANSWERS[language];
  return (
    <div
      lang={language}
      role="group"
      aria-label={ASK[language][purpose]}
      aria-describedby={noticeId}
    >
      <Choice
        label={ASK[language][purpose]}
        options={[
          { value: 'yes', label: words.yes },
          { value: 'no', label: words.no },
        ]}
        value={answer === null ? null : answer ? 'yes' : 'no'}
        onChange={(v) => onAnswer(v === 'yes')}
        className="flex flex-wrap items-center justify-between gap-x-4 [&>span]:text-soma-md [&>span]:text-soma-ink"
      />
      <p id={noticeId} className="text-soma-sm text-soma-muted">
        {CONSENT_NOTICES[language][purpose]}
      </p>
      {answer !== null ? (
        <WordAction onClick={() => onAnswer(null)}>{words.undo}</WordAction>
      ) : (
        before && <p className="text-soma-sm">{describeConsent(before, language)}</p>
      )}
    </div>
  );
}
