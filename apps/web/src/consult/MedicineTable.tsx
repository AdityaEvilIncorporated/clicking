import type { SafetyAlert } from '@clinic-os/safety';
import type { Duration, Frequency, RxDraftDrug } from '@clinic-os/schemas';
import {
  OVERRIDE_REASONS,
  OVERRIDE_REASON_LABELS,
  alertKey,
  type OverrideReason,
} from '@clinic-os/scribe';
import type { RxDraft } from '@clinic-os/schemas';
import { cn } from '@clinic-os/ui';
import { Info } from 'lucide-react';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import type { DrugOption } from './api';
import {
  DAYS_OPTIONS,
  DOSE_OPTIONS,
  FREQUENCY_OPTIONS,
  TIMING_OPTIONS,
  blankMed,
  durationShort,
  rowKey,
  sentenceCase,
  type MedRow,
} from './model';

/** A tiny anchored popover that closes on outside click or Escape. */
export function Popover({
  open,
  onClose,
  className,
  children,
  label,
}: {
  open: boolean;
  onClose: () => void;
  className?: string;
  children: ReactNode;
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.parentElement?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      className={cn(
        'absolute left-0 top-full mt-gutter-xs bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xs z-30 flex flex-col min-w-[9rem]',
        className,
      )}
    >
      {children}
    </div>
  );
}

const optionClass =
  'text-left px-gutter-sm py-gutter-xs rounded hover:bg-light-surface-container font-body text-body-sm text-light-on-surface tabular-nums whitespace-nowrap';
const cellClass =
  'min-h-[36px] px-gutter-sm rounded hover:bg-light-surface-container font-body text-body-sm text-light-on-surface tabular-nums whitespace-nowrap';
const missingClass =
  'min-h-[36px] px-gutter-sm rounded border border-safety-red bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm tabular-nums whitespace-nowrap';

type CellField = 'dose' | 'frequency' | 'timing' | 'days' | 'drug';

export interface MedicineTableProps {
  rows: MedRow[];
  rx: RxDraft;
  alerts: readonly SafetyAlert[];
  overrides: Readonly<Record<string, OverrideReason>>;
  readOnly: boolean;
  onChange: (rows: MedRow[]) => void;
  onOverride: (key: string, reason: OverrideReason | null) => void;
  searchDrugs: (q: string) => Promise<DrugOption[]>;
}

function useDrugSearch(searchDrugs: (q: string) => Promise<DrugOption[]>, q: string) {
  const [results, setResults] = useState<DrugOption[]>([]);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setResults([]);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      searchDrugs(term)
        .then((r) => live && setResults(r))
        .catch(() => live && setResults([]));
    }, 180);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, searchDrugs]);
  return results;
}

function alertText(a: SafetyAlert): string {
  switch (a.code) {
    case 'ALLERGY':
      return `Allergy: patient is allergic to ${a.allergen ?? 'this medicine'}.`;
    case 'MAX_DAILY_DOSE':
      return `Above the daily limit for ${a.salt ?? 'this salt'}: ${a.total_mg ?? '?'} mg a day (limit ${a.limit_mg ?? '?'} mg).`;
    case 'DUPLICATE_SALT':
      return `Same salt as another medicine (${a.salt ?? ''}).`;
    case 'PEDIATRIC_WEIGHT_MISSING':
      return 'Child: record the weight for a liquid dose.';
    case 'SCHEDULE_H1':
      return 'Schedule H1: keep the record.';
    case 'SCHEDULE_X':
      return 'Schedule X: needs a separate copy.';
  }
}

export function MedicineTable(props: MedicineTableProps) {
  const { rows, rx, alerts, overrides, readOnly, onChange, onOverride, searchDrugs } = props;
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState('');
  const [drugQuery, setDrugQuery] = useState('');
  const [manualSalt, setManualSalt] = useState('');
  const addResults = useDrugSearch(searchDrugs, adding);
  const pickResults = useDrugSearch(searchDrugs, drugQuery);
  const close = () => setOpen(null);

  const update = (i: number, med: Partial<RxDraftDrug>, extra: Partial<MedRow> = {}) =>
    onChange(rows.map((r, k) => (k === i ? { ...r, ...extra, med: { ...r.med, ...med } } : r)));
  const remove = (i: number) => onChange(rows.filter((_, k) => k !== i));
  const toggle = (id: string) => {
    setOpen((cur) => (cur === id ? null : id));
    setDrugQuery('');
    setManualSalt('');
  };

  const pickDrug = (
    i: number,
    d: { drug_id: string | null; brand: string; generic_salt: string | null },
  ) => {
    update(
      i,
      { brand: d.brand, generic_salt: d.generic_salt },
      { drugId: d.drug_id, review: null },
    );
    close();
  };

  const addRow = (d: DrugOption | null) => {
    const typed = adding.trim();
    if (!d && !typed) return;
    const med = d
      ? blankMed({ brand: d.brand, generic_salt: d.generic_salt })
      : blankMed({ brand: typed });
    onChange([
      ...rows,
      { key: rowKey(), med, drugId: d?.drug_id ?? null, review: null, unconfirmed: false },
    ]);
    setAdding('');
  };

  const cell = (
    i: number,
    field: CellField,
    label: string | null,
    missingLabel: string,
    body: ReactNode,
  ) => {
    const id = `${field}-${i}`;
    const missing = label === null;
    return (
      <div className="relative">
        <button
          type="button"
          data-testid={`cell-${field}-${i}`}
          data-missing={missing ? 'true' : undefined}
          disabled={readOnly}
          onClick={() => toggle(id)}
          className={missing && field !== 'timing' ? missingClass : cellClass}
        >
          {missing ? (field === 'timing' ? '—' : missingLabel) : label} {readOnly ? '' : '▾'}
        </button>
        <Popover open={open === id} onClose={close} label={`Choose ${field}`}>
          {body}
        </Popover>
      </div>
    );
  };

  return (
    <section
      aria-label="Medications"
      className="bg-light-surface border border-light-outline-variant rounded-lg overflow-visible"
    >
      <table className="w-full text-left border-collapse">
        <thead>
          <tr className="border-b border-light-outline-variant">
            <th className="py-gutter-md px-gutter-lg font-label text-label-sm text-light-on-surface-variant">
              Medicine
            </th>
            <th className="py-gutter-md px-gutter-sm font-label text-label-sm text-light-on-surface-variant w-28">
              Dose
            </th>
            <th className="py-gutter-md px-gutter-sm font-label text-label-sm text-light-on-surface-variant w-28">
              Frequency
            </th>
            <th className="py-gutter-md px-gutter-sm font-label text-label-sm text-light-on-surface-variant w-32">
              Timing
            </th>
            <th className="py-gutter-md px-gutter-sm font-label text-label-sm text-light-on-surface-variant w-20">
              Days
            </th>
            <th className="py-gutter-md px-gutter-md w-10">
              <span className="sr-only">Remove</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-light-outline-variant">
          {rows.map((row, i) => {
            const m = row.med;
            const amber =
              !readOnly &&
              row.review !== null &&
              row.review.status === 'AMBER' &&
              row.review.flags.includes('LOW_MATCH');
            const needsDrug =
              !readOnly && row.review !== null && row.review.flags.includes('NOT_IN_MASTER');
            const mine = alerts.filter((a) => a.indexes.includes(i));
            const blocks = mine.filter((a) => a.severity === 'block');
            const quiet = mine.filter((a) => a.severity !== 'block');
            const name = m.brand ?? m.generic_salt ?? 'Medicine';
            const flagged = row.unconfirmed || blocks.length > 0;
            return (
              <Fragment key={row.key}>
                <tr
                  data-testid={`med-row-${i}`}
                  data-row-state={row.unconfirmed ? 'unconfirmed' : amber ? 'amber' : 'plain'}
                >
                  <td
                    className={cn(
                      'py-gutter-md px-gutter-lg',
                      flagged && 'border-l-2 border-safety-red',
                    )}
                  >
                    <div className="relative group flex items-start gap-gutter-xs">
                      <div>
                        <button
                          type="button"
                          data-testid={`cell-drug-${i}`}
                          disabled={readOnly}
                          onClick={() => toggle(`drug-${i}`)}
                          className={cn(
                            'text-left font-label text-label-lg text-light-on-surface',
                            amber &&
                              'underline decoration-safety-amber decoration-2 underline-offset-4',
                          )}
                        >
                          {name}
                        </button>
                        {m.brand && m.generic_salt ? (
                          <div className="font-body text-body-sm text-light-on-surface-variant">
                            {m.generic_salt}
                          </div>
                        ) : m.generic_salt === null ? (
                          <button
                            type="button"
                            data-testid={`cell-salt-${i}`}
                            data-missing="true"
                            disabled={readOnly}
                            onClick={() => toggle(`drug-${i}`)}
                            className="mt-gutter-xs min-h-[28px] px-gutter-sm rounded border border-safety-red bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm"
                          >
                            {needsDrug ? 'Not in drug list · add salt ▾' : 'Select salt ▾'}
                          </button>
                        ) : null}
                      </div>
                      {m.source_quote ? (
                        <span className="relative">
                          <Info
                            aria-label="Source"
                            tabIndex={0}
                            className="w-4 h-4 mt-1 text-light-outline opacity-0 group-hover:opacity-100 focus:opacity-100"
                          />
                          <span
                            role="tooltip"
                            className="hidden group-hover:block absolute left-0 top-6 z-30 w-72 bg-light-surface border border-light-outline-variant rounded-lg p-gutter-sm font-body text-body-sm text-light-on-surface-variant"
                          >
                            “{m.source_quote}”
                          </span>
                        </span>
                      ) : null}
                      <Popover
                        open={open === `drug-${i}`}
                        onClose={close}
                        label="Choose medicine"
                        className="w-80"
                      >
                        {(row.review?.candidates ?? []).map((c) => (
                          <button
                            key={`${c.drug_id ?? c.brand}`}
                            type="button"
                            className={optionClass}
                            onClick={() => pickDrug(i, c)}
                          >
                            <span className="font-label text-label-sm">{c.brand}</span>
                            {c.generic_salt ? (
                              <span className="block text-light-on-surface-variant">
                                {c.generic_salt}
                              </span>
                            ) : null}
                          </button>
                        ))}
                        <input
                          aria-label="Search medicine"
                          placeholder="Search medicine…"
                          value={drugQuery}
                          onChange={(e) => setDrugQuery(e.target.value)}
                          className="mt-gutter-xs w-full rounded border border-light-outline-variant px-gutter-sm py-gutter-xs font-body text-body-sm"
                        />
                        {pickResults.map((d) => (
                          <button
                            key={d.drug_id}
                            type="button"
                            className={optionClass}
                            onClick={() => pickDrug(i, d)}
                          >
                            <span className="font-label text-label-sm">{d.brand}</span>
                            <span className="block text-light-on-surface-variant">
                              {d.generic_salt}
                            </span>
                          </button>
                        ))}
                        {m.generic_salt === null ? (
                          <form
                            className="mt-gutter-xs flex gap-gutter-xs"
                            onSubmit={(e) => {
                              e.preventDefault();
                              const salt = manualSalt.trim();
                              if (!salt) return;
                              update(i, { generic_salt: salt }, { review: null });
                              close();
                            }}
                          >
                            <input
                              aria-label="Generic salt"
                              placeholder="Generic salt, e.g. Paracetamol 650 mg"
                              value={manualSalt}
                              onChange={(e) => setManualSalt(e.target.value)}
                              className="flex-1 rounded border border-light-outline-variant px-gutter-sm py-gutter-xs font-body text-body-sm"
                            />
                            <button type="submit" className={optionClass}>
                              Set
                            </button>
                          </form>
                        ) : null}
                      </Popover>
                    </div>
                  </td>
                  <td className="py-gutter-md px-gutter-sm">
                    {cell(
                      i,
                      'dose',
                      m.dose,
                      'Select dose',
                      DOSE_OPTIONS.map((d) => (
                        <button
                          key={d}
                          type="button"
                          className={optionClass}
                          onClick={() => (update(i, { dose: d }), close())}
                        >
                          {d}
                        </button>
                      )),
                    )}
                  </td>
                  <td className="py-gutter-md px-gutter-sm">
                    {cell(
                      i,
                      'frequency',
                      m.frequency,
                      'Select',
                      FREQUENCY_OPTIONS.map((f) => (
                        <button
                          key={f.value}
                          type="button"
                          className={optionClass}
                          onClick={() => (update(i, { frequency: f.value as Frequency }), close())}
                        >
                          {f.label}
                        </button>
                      )),
                    )}
                  </td>
                  <td className="py-gutter-md px-gutter-sm">
                    {cell(
                      i,
                      'timing',
                      sentenceCase(m.instructions),
                      '—',
                      TIMING_OPTIONS.map((t) => (
                        <button
                          key={t}
                          type="button"
                          className={optionClass}
                          onClick={() => (update(i, { instructions: t.toLowerCase() }), close())}
                        >
                          {t}
                        </button>
                      )),
                    )}
                  </td>
                  <td className="py-gutter-md px-gutter-sm">
                    {cell(
                      i,
                      'days',
                      durationShort(m.duration),
                      'Days',
                      DAYS_OPTIONS.map((d) => (
                        <button
                          key={d.label}
                          type="button"
                          className={optionClass}
                          onClick={() => (update(i, { duration: d.value as Duration }), close())}
                        >
                          {d.label}
                        </button>
                      )),
                    )}
                  </td>
                  <td className="py-gutter-md px-gutter-md text-right">
                    {readOnly ? null : (
                      <button
                        type="button"
                        aria-label={`Remove ${name}`}
                        onClick={() => remove(i)}
                        className="text-light-outline hover:text-light-on-surface font-body text-body-md"
                      >
                        ×
                      </button>
                    )}
                  </td>
                </tr>
                {row.unconfirmed && !readOnly ? (
                  <tr data-testid={`unconfirmed-${i}`}>
                    <td
                      colSpan={6}
                      className="px-gutter-lg pb-gutter-md border-l-2 border-safety-red"
                    >
                      <div className="flex items-center gap-gutter-md font-body text-body-sm text-on-safety-red-bg">
                        <span>Not clearly heard in the consultation. Keep it?</span>
                        <button
                          type="button"
                          className="font-label text-label-sm underline"
                          onClick={() => update(i, {}, { unconfirmed: false })}
                        >
                          Keep
                        </button>
                        <button
                          type="button"
                          className="font-label text-label-sm underline"
                          onClick={() => remove(i)}
                        >
                          Remove
                        </button>
                      </div>
                    </td>
                  </tr>
                ) : null}
                {blocks.map((a) => {
                  // One override control per alert, on its first row.
                  if (a.indexes[0] !== i) return null;
                  const key = alertKey(a, rx);
                  return (
                    <tr key={key} data-testid={`alert-${a.code}-${i}`}>
                      <td
                        colSpan={6}
                        className="px-gutter-lg pb-gutter-md border-l-2 border-safety-red"
                      >
                        <div className="flex flex-wrap items-center gap-gutter-md font-body text-body-sm text-on-safety-red-bg">
                          <span>{alertText(a)}</span>
                          <select
                            aria-label="Reason to continue"
                            disabled={readOnly}
                            value={overrides[key] ?? ''}
                            onChange={(e) =>
                              onOverride(
                                key,
                                e.target.value ? (e.target.value as OverrideReason) : null,
                              )
                            }
                            className="h-8 rounded border border-light-outline-variant bg-light-surface font-label text-label-sm text-light-on-surface"
                          >
                            <option value="">Reason to continue…</option>
                            {OVERRIDE_REASONS.map((r) => (
                              <option key={r} value={r}>
                                {OVERRIDE_REASON_LABELS[r]}
                              </option>
                            ))}
                          </select>
                          <span className="text-light-on-surface-variant">
                            or remove the medicine.
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {quiet.length > 0 ? (
                  <tr>
                    <td colSpan={6} className="px-gutter-lg pb-gutter-sm">
                      {quiet.map((a) => (
                        <p
                          key={`${a.code}-${a.indexes.join()}`}
                          className="font-body text-body-sm text-light-on-surface-variant"
                        >
                          {alertText(a)}
                        </p>
                      ))}
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
          {readOnly ? null : (
            <tr>
              <td colSpan={6} className="py-gutter-md px-gutter-lg">
                <div className="relative">
                  <input
                    type="text"
                    aria-label="Add medicine"
                    placeholder="Add medicine..."
                    value={adding}
                    onChange={(e) => setAdding(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addRow(addResults[0] ?? null);
                      }
                    }}
                    className="w-full border-0 p-0 focus:ring-0 font-body text-body-md text-light-on-surface placeholder:text-light-outline bg-transparent"
                  />
                  {addResults.length > 0 ? (
                    <div
                      role="listbox"
                      aria-label="Medicine suggestions"
                      className="absolute left-0 top-full mt-gutter-xs w-96 bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xs z-30 flex flex-col"
                    >
                      {addResults.map((d) => (
                        <button
                          key={d.drug_id}
                          type="button"
                          role="option"
                          aria-selected={false}
                          className={optionClass}
                          onClick={() => addRow(d)}
                        >
                          <span className="font-label text-label-sm">{d.brand}</span>
                          <span className="block text-light-on-surface-variant">
                            {d.generic_salt}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}
