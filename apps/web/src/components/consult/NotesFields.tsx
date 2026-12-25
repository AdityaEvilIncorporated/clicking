import type { RxDraft } from '@clinic-os/schemas';
import { Field, SelectField } from '@clinic-os/ui';
import { useState } from 'react';
import { formatFollowUpInput, parseFollowUpInput, splitItems } from '../../consult/format';
import { COMPLAINT_SUGGESTIONS, FOLLOW_UP_PRESETS } from '../../consult/presets';
import { SuggestField } from './SuggestField';

export interface NotesProps {
  rx: RxDraft;
  /** Changes when the whole draft was replaced: the typed text then follows the draft. */
  serial: number;
  onEdit: (change: (prev: RxDraft) => RxDraft) => void;
}

/** Text as typed. Parsing "a, b" on every key must not fight the person typing the comma. */
function useTyped(fromRx: string, serial: number) {
  const [text, setText] = useState(fromRx);
  const [seen, setSeen] = useState(serial);
  if (seen !== serial) {
    setSeen(serial);
    setText(fromRx);
  }
  return [text, setText] as const;
}

type Certainty = RxDraft['diagnosis'][number]['certainty'];

/** Above the medicines: what is wrong. */
export function ProblemFields({ rx, serial, onEdit }: NotesProps) {
  const [complaints, setComplaints] = useTyped(
    rx.chief_complaints.map((c) => c.text).join(', '),
    serial,
  );
  const [diagnosis, setDiagnosis] = useTyped(rx.diagnosis.map((d) => d.text).join(', '), serial);
  /** Chosen before a diagnosis is typed. Nothing is chosen for the doctor. */
  const [certainty, setCertainty] = useState<Certainty>(rx.diagnosis[0]?.certainty ?? null);
  const shownCertainty = rx.diagnosis[0] ? rx.diagnosis[0].certainty : certainty;

  const editComplaints = (raw: string) => {
    setComplaints(raw);
    const items = splitItems(raw).map((text) => ({ text, source_quote: null, confidence: null }));
    onEdit((prev) => ({ ...prev, chief_complaints: items }));
  };
  const editDiagnosis = (raw: string, sure: Certainty) => {
    setDiagnosis(raw);
    setCertainty(sure);
    const items = splitItems(raw).map((text) => ({
      text,
      certainty: sure,
      source_quote: null,
      confidence: null,
    }));
    onEdit((prev) => ({ ...prev, diagnosis: items }));
  };

  const parts = complaints.split(',');
  const current = (parts[parts.length - 1] ?? '').trim();
  const earlier = parts
    .slice(0, -1)
    .map((s) => s.trim())
    .filter(Boolean);
  const lowerEarlier = new Set(earlier.map((s) => s.toLowerCase()));
  const matching = COMPLAINT_SUGGESTIONS.filter(
    (c) =>
      !lowerEarlier.has(c.toLowerCase()) &&
      (current.length === 0 || c.toLowerCase().includes(current.toLowerCase())),
  );
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-3">
      <SuggestField
        className="flex-[1_1_220px]"
        label="Complaints"
        value={complaints}
        onChange={editComplaints}
        openOnFocus={false}
        placeholder="Type any complaint (e.g. fever, dry cough x 3 days)"
        listLabel="Common complaints"
        suggestions={matching.map((c) => ({
          key: c,
          content: c,
          onPick: () => editComplaints([...earlier, c].join(', ')),
        }))}
      />
      <Field
        className="flex-[1_1_180px]"
        label="Diagnosis"
        value={diagnosis}
        onChange={(e) => editDiagnosis(e.target.value, shownCertainty)}
        placeholder="Such as acute viral fever"
      />
      <SelectField
        className="flex-[0_1_130px]"
        label="Certainty"
        value={shownCertainty ?? ''}
        onChange={(e) => editDiagnosis(diagnosis, (e.target.value || null) as Certainty)}
      >
        <option value="">Not set</option>
        <option value="provisional">Provisional</option>
        <option value="confirmed">Confirmed</option>
      </SelectField>
    </div>
  );
}

/** Below the medicines: what happens next. */
export function PlanFields({ rx, serial, onEdit }: NotesProps) {
  const [tests, setTests] = useTyped(rx.investigations.map((i) => i.name).join(', '), serial);
  const [advice, setAdvice] = useTyped(rx.advice.map((a) => a.text).join(', '), serial);
  const [followUp, setFollowUp] = useTyped(formatFollowUpInput(rx.follow_up), serial);
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-3">
      <Field
        className="flex-[1_1_220px]"
        label="Tests"
        value={tests}
        placeholder="Such as CBC if fever > 5 days"
        onChange={(e) => {
          setTests(e.target.value);
          const items = splitItems(e.target.value).map((name) => ({ name, source_quote: null }));
          onEdit((prev) => ({ ...prev, investigations: items }));
        }}
      />
      <Field
        className="flex-[1_1_220px]"
        label="Advice"
        value={advice}
        placeholder="Such as steam inhalation, stay hydrated"
        onChange={(e) => {
          setAdvice(e.target.value);
          const items = splitItems(e.target.value).map((text) => ({ text, source_quote: null }));
          onEdit((prev) => ({ ...prev, advice: items }));
        }}
      />
      <SuggestField
        className="flex-[1_1_220px]"
        label="Follow-up"
        value={followUp}
        onChange={(raw) => {
          setFollowUp(raw);
          onEdit((prev) => ({ ...prev, follow_up: parseFollowUpInput(raw) }));
        }}
        placeholder="Such as after 3 days"
        listLabel="Common follow-ups"
        suggestions={FOLLOW_UP_PRESETS.map((p) => ({
          key: p.label,
          content: p.label,
          onPick: () => {
            setFollowUp(p.label);
            onEdit((prev) => ({ ...prev, follow_up: p.value }));
          },
        }))}
      />
    </div>
  );
}
