import { Choice, Field, WordAction } from '@clinic-os/ui';
import { useEffect, useRef, useState } from 'react';
import { searchBillingPatients } from './api-client';
import { errorText } from './money';
import type { BillingPatientOptionDto } from './types';

type Results = BillingPatientOptionDto[] | 'searching' | null;

/** Any of the clinic's patients, found by the server from a typed name or phone. */
export function PatientFinder({
  chosen,
  onChoose,
}: {
  chosen: BillingPatientOptionDto | null;
  onChoose: (patient: BillingPatientOptionDto | null) => void;
}) {
  const [text, setText] = useState('');
  const [results, setResults] = useState<Results>(null);
  const [error, setError] = useState<string | null>(null);
  /** The newest search. A slower answer for older text is dropped. */
  const newest = useRef(0);
  const q = text.trim();

  useEffect(() => {
    const mine = (newest.current += 1);
    setError(null);
    if (q.length < 2) {
      setResults(null);
      return;
    }
    setResults('searching');
    const timer = setTimeout(() => {
      searchBillingPatients(q).then(
        ({ patients }) => {
          if (mine === newest.current) setResults(patients);
        },
        (err: unknown) => {
          if (mine !== newest.current) return;
          setResults(null);
          setError(errorText(err, 'The search did not work. Change the text to try again.'));
        },
      );
    }, 300);
    return () => clearTimeout(timer);
  }, [q]);

  if (chosen) {
    return (
      <div className="flex flex-wrap items-center gap-x-6">
        <p>
          <span className="block text-soma-sm text-soma-muted">Patient</span>
          <strong className="font-semibold">{chosen.full_name}</strong>{' '}
          {chosen.patient_code ? (
            <span className="tabular-nums text-soma-muted">{`${chosen.patient_code} · `}</span>
          ) : null}
          {chosen.phone}
        </p>
        <WordAction
          onClick={() => {
            onChoose(null);
            setText('');
          }}
        >
          Change patient
        </WordAction>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <Field
        label="Patient's name or phone"
        placeholder="Name, phone or Patient ID"
        type="search"
        autoComplete="off"
        maxLength={120}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div role="status">
        {results === 'searching' ? <p className="text-soma-muted">Searching</p> : null}
        {Array.isArray(results) && results.length === 0 ? (
          <p>No patient found. Check the spelling or the number.</p>
        ) : null}
        {error ? <p className="text-soma-red">{error}</p> : null}
      </div>
      {Array.isArray(results) && results.length > 0 ? (
        <Choice
          label="Choose the patient"
          className="max-h-56 overflow-y-auto"
          options={results.map((p) => ({
            value: p.id,
            label: p.patient_code
              ? `${p.full_name}, ${p.patient_code}, ${p.phone}`
              : `${p.full_name}, ${p.phone}`,
          }))}
          value={null}
          onChange={(id) => onChoose(results.find((p) => p.id === id) ?? null)}
        />
      ) : null}
    </div>
  );
}
