import {
  CONSENT_ANSWERS,
  CONSENT_NOTICES,
  describeConsent,
  type AskedConsent,
  type ConsentAnswer,
  type Language,
} from '@clinic-os/schemas';
import { Choice, WordAction } from '@clinic-os/ui';

export interface ConsentQuestionProps {
  purpose: AskedConsent;
  language: Language;
  /** What the patient said last time, if ever. */
  before: ConsentAnswer | null | undefined;
  /** null: not answered now. Nothing is ever chosen for the patient. */
  answer: boolean | null;
  onAnswer: (answer: boolean | null) => void;
}

/** One consent at check-in: the notice, where the patient stands, and a choice to change it. */
export function ConsentQuestion({
  purpose,
  language,
  before,
  answer,
  onAnswer,
}: ConsentQuestionProps) {
  const words = CONSENT_ANSWERS[language];
  return (
    <div lang={language}>
      <Choice
        label={CONSENT_NOTICES[language][purpose]}
        options={[
          { value: 'yes', label: words.yes },
          { value: 'no', label: words.no },
        ]}
        value={answer === null ? null : answer ? 'yes' : 'no'}
        onChange={(v) => onAnswer(v === 'yes')}
      />
      {answer === null ? (
        <p className="text-soma-sm">{describeConsent(before, language)}</p>
      ) : (
        <WordAction onClick={() => onAnswer(null)}>{words.undo}</WordAction>
      )}
    </div>
  );
}
