import {
  Choice,
  Dialog,
  FilledButton,
  MessageLine,
  SelectField,
  SkeletonRows,
  Table,
  WordAction,
} from '@clinic-os/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  UploadConfirmItem,
  UploadConfirmResponse,
  UploadDoctor,
  UploadPreviewResponse,
  UploadPreviewRow,
} from '../api/schemas';
import {
  confirmMedicineUpload,
  listUploadDoctors,
  previewMedicineUpload,
  sampleUploadUrl,
  TemplatesApiError,
} from './api-client';

const MAX_CLIENT_BYTES = 1024 * 1024;
type RowFilter = 'all' | 'unclear' | 'new' | 'found';

export interface UploadMedicinesDialogProps {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  fetcher?: typeof fetch;
}

function defaultChoiceFor(row: UploadPreviewRow): string {
  if (row.status === 'found' && row.match) return `use:${row.match.id}`;
  if (row.status === 'new') return 'new';
  // Similar names are never auto-joined: the person must explicitly choose.
  return 'skip';
}

function errorMessageFor(err: unknown): string {
  if (err instanceof TemplatesApiError) {
    if (err.problems.length > 0) return err.problems.slice(0, 5).join(' ');
    switch (err.code) {
      case 'file_too_large':
        return 'The file must be 1 MB or smaller.';
      case 'file_type_not_allowed':
        return 'Upload a .csv or .xlsx file.';
      case 'too_many_rows':
        return 'At most 1,000 medicines are allowed per upload.';
      case 'file_empty':
        return 'The file has no medicines.';
      case 'invalid_doctor':
        return 'Choose at least one active doctor from this clinic.';
      case 'drug_not_found':
        return 'One of the chosen medicines is no longer available. Check the file again.';
      case 'role_not_allowed':
        return 'Only a clinic owner or doctor can upload medicines.';
      default:
        return 'Could not check this file. Please try again.';
    }
  }
  return 'Could not check this file. Please try again.';
}

function statusLabel(row: UploadPreviewRow): string {
  if (row.status === 'found') {
    return row.match?.is_clinic_custom ? 'Already in this clinic' : 'Found in shared list';
  }
  if (row.status === 'new') return 'New for this clinic';
  return 'Not clear, please choose';
}

export function UploadMedicinesDialog({
  open,
  onClose,
  onSaved,
  fetcher,
}: UploadMedicinesDialogProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [step, setStep] = useState<'pick' | 'preview' | 'done'>('pick');
  const [file, setFile] = useState<File | null>(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<UploadPreviewResponse | null>(null);
  const [choices, setChoices] = useState<Record<number, string>>({});
  const [filter, setFilter] = useState<RowFilter>('all');
  const [doctors, setDoctors] = useState<UploadDoctor[]>([]);
  const [selectedDoctorIds, setSelectedDoctorIds] = useState<string[]>([]);
  const [loadingDoctors, setLoadingDoctors] = useState(false);
  const [result, setResult] = useState<UploadConfirmResponse | null>(null);

  useEffect(() => {
    if (!open) return;
    setStep('pick');
    setFile(null);
    setError(null);
    setPreview(null);
    setChoices({});
    setFilter('all');
    setResult(null);
    if (inputRef.current) inputRef.current.value = '';

    let active = true;
    setLoadingDoctors(true);
    void listUploadDoctors(fetcher)
      .then((list) => {
        if (!active) return;
        setDoctors(list);
        setSelectedDoctorIds(list.map((d) => d.id));
      })
      .catch(() => {
        if (!active) return;
        setDoctors([]);
        setError('Could not load the clinic doctors. Close and try again.');
      })
      .finally(() => {
        if (active) setLoadingDoctors(false);
      });
    return () => {
      active = false;
    };
  }, [open, fetcher]);

  const filteredRows = useMemo(() => {
    if (!preview) return [];
    if (filter === 'all') return preview.rows;
    return preview.rows.filter((r) => r.status === filter);
  }, [preview, filter]);

  const selectedCount = useMemo(() => {
    if (!preview) return 0;
    return preview.rows.filter((r) => (choices[r.line] ?? 'skip') !== 'skip').length;
  }, [preview, choices]);

  const handleFileChange = (next: File | null) => {
    setError(null);
    setFile(next);
    if (next && next.size > MAX_CLIENT_BYTES) {
      setError('The file must be 1 MB or smaller.');
    }
  };

  const handleCheck = async () => {
    if (!file) {
      setError('Choose a .csv or .xlsx file first.');
      return;
    }
    if (file.size > MAX_CLIENT_BYTES) {
      setError('The file must be 1 MB or smaller.');
      return;
    }
    setChecking(true);
    setError(null);
    try {
      const res = await previewMedicineUpload(file, fetcher);
      const nextChoices: Record<number, string> = {};
      for (const row of res.rows) {
        nextChoices[row.line] = defaultChoiceFor(row);
      }
      setPreview(res);
      setChoices(nextChoices);
      setFilter(res.summary.unclear > 0 ? 'unclear' : 'all');
      setStep('preview');
    } catch (err) {
      setError(errorMessageFor(err));
    } finally {
      setChecking(false);
    }
  };

  const toggleDoctor = (doctorId: string) => {
    setSelectedDoctorIds((prev) =>
      prev.includes(doctorId) ? prev.filter((id) => id !== doctorId) : [...prev, doctorId],
    );
  };

  const handleConfirm = async () => {
    if (!preview) return;
    if (selectedDoctorIds.length === 0) {
      setError('Choose at least one doctor.');
      return;
    }
    const items: UploadConfirmItem[] = preview.rows.map((row) => {
      const choice = choices[row.line] ?? 'skip';
      if (choice.startsWith('use:')) {
        return { line: row.line, action: 'use_existing', drug_id: choice.slice(4) };
      }
      if (choice === 'new') {
        return {
          line: row.line,
          action: 'add_new',
          name: row.name,
          salt: row.salt,
          strength: row.strength,
          form: row.form,
        };
      }
      return { line: row.line, action: 'skip' };
    });

    setSaving(true);
    setError(null);
    try {
      const saved = await confirmMedicineUpload({ doctor_ids: selectedDoctorIds, items }, fetcher);
      setResult(saved);
      setStep('done');
      onSaved();
    } catch (err) {
      setError(errorMessageFor(err));
    } finally {
      setSaving(false);
    }
  };

  const title =
    step === 'pick'
      ? 'Upload medicine list'
      : step === 'preview'
        ? 'Check medicines before saving'
        : 'Medicines saved';

  const actions =
    step === 'pick' ? (
      <>
        <WordAction onClick={onClose}>Cancel</WordAction>
        <FilledButton
          busy={checking}
          busyLabel="Checking"
          disabled={!file || file.size > MAX_CLIENT_BYTES}
          onClick={() => void handleCheck()}
        >
          Check file
        </FilledButton>
      </>
    ) : step === 'preview' ? (
      <>
        <WordAction
          onClick={() => {
            setStep('pick');
            setError(null);
          }}
        >
          Choose another file
        </WordAction>
        <FilledButton
          busy={saving}
          busyLabel="Saving"
          disabled={selectedDoctorIds.length === 0 || selectedCount === 0}
          onClick={() => void handleConfirm()}
        >
          Save medicines
        </FilledButton>
      </>
    ) : (
      <FilledButton onClick={onClose}>Done</FilledButton>
    );

  return (
    <Dialog
      open={open}
      title={title}
      onClose={onClose}
      {...(step === 'preview' ? { className: '!w-[min(56rem,calc(100vw-2rem))]' } : {})}
      actions={actions}
    >
      <div className="flex flex-col gap-4">
        {error && <MessageLine tone="danger" lead={error} />}

        {step === 'pick' && (
          <>
            <p className="text-soma-md text-soma-ink">
              Upload a CSV or Excel file (.csv or .xlsx) with columns: <strong>name</strong>{' '}
              (required), salt, strength, form. Up to 1,000 lines and 1 MB, with at most 300 names
              that are not in the list. Nothing is saved until you check the list.
            </p>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 bg-soma-wash p-3">
              <span className="text-soma-sm text-soma-muted">Download sample file</span>
              <a
                href={sampleUploadUrl('csv')}
                download="soma-medicines-sample.csv"
                className="inline-flex min-h-[44px] items-center font-semibold text-soma-pen underline-offset-4 hover:text-soma-deep hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-soma-pen md:min-h-[40px]"
              >
                Sample CSV
              </a>
              <a
                href={sampleUploadUrl('xlsx')}
                download="soma-medicines-sample.xlsx"
                className="inline-flex min-h-[44px] items-center font-semibold text-soma-pen underline-offset-4 hover:text-soma-deep hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-soma-pen md:min-h-[40px]"
              >
                Sample Excel (.xlsx)
              </a>
            </div>

            <label className="flex flex-col gap-2">
              <span className="text-soma-sm text-soma-muted">Medicine file (.csv or .xlsx)</span>
              <input
                ref={inputRef}
                type="file"
                accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="min-h-[40px] border-b border-soma-field py-2 text-soma-md text-soma-ink file:mr-4 file:border-0 file:bg-soma-wash file:px-3 file:py-1.5 file:text-soma-sm file:font-semibold file:text-soma-pen"
                onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
              />
            </label>
          </>
        )}

        {step === 'preview' && preview && (
          <>
            <p className="text-soma-md text-soma-ink tabular-nums">
              {preview.summary.total} lines checked: {preview.summary.found} found,{' '}
              {preview.summary.new_count} new for this clinic, {preview.summary.unclear} not clear.
              {preview.summary.not_checked > 0 && (
                <> {preview.summary.not_checked} without a known salt will show Not checked.</>
              )}
              {preview.summary.duplicates > 0 && (
                <> {preview.summary.duplicates} repeat lines inside this file.</>
              )}
            </p>

            {preview.summary.unclear > 0 && (
              <MessageLine
                tone="warn"
                lead={
                  preview.summary.unclear === 1
                    ? '1 similar name was not matched automatically.'
                    : `${preview.summary.unclear} similar names were not matched automatically.`
                }
              >
                Choose a listed medicine, add as new for this clinic, or leave on Skip.
              </MessageLine>
            )}

            <div className="flex flex-col gap-2 bg-soma-wash p-3">
              <span className="text-soma-sm text-soma-muted">Save to My medicines for</span>
              {loadingDoctors ? (
                <SkeletonRows rows={1} label="Loading doctors" />
              ) : (
                <div className="flex flex-wrap gap-x-6 gap-y-2">
                  {doctors.map((doc) => (
                    <label
                      key={doc.id}
                      className="flex min-h-[38px] cursor-pointer items-center gap-2 text-soma-md"
                    >
                      <input
                        type="checkbox"
                        checked={selectedDoctorIds.includes(doc.id)}
                        onChange={() => toggleDoctor(doc.id)}
                        className="h-4 w-4 accent-soma-pen"
                      />
                      <span>{doc.name}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            <Choice<RowFilter>
              label="Filter preview rows"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: `All (${preview.summary.total})` },
                { value: 'unclear', label: `Not clear (${preview.summary.unclear})` },
                { value: 'new', label: `New (${preview.summary.new_count})` },
                { value: 'found', label: `Found (${preview.summary.found})` },
              ]}
            />

            {filteredRows.length === 0 ? (
              <p className="py-3 text-soma-muted">No lines in this group.</p>
            ) : (
              <div className="max-h-[24rem] overflow-y-auto">
                <Table<UploadPreviewRow>
                  key={filter}
                  caption="Preview of medicines to save"
                  minWidth={620}
                  rows={filteredRows}
                  rowKey={(row) => String(row.line)}
                  columns={[
                    {
                      id: 'line',
                      header: 'Line',
                      numeric: true,
                      cell: (row) => String(row.line),
                    },
                    {
                      id: 'medicine',
                      header: 'Medicine',
                      cell: (row) => (
                        <div>
                          <strong className="block font-semibold">{row.name}</strong>
                          <span className="block text-soma-sm text-soma-muted">
                            {[row.salt ?? 'Not checked', row.strength, row.form]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                          {row.duplicate_of_line !== null && (
                            <span className="block text-soma-sm text-soma-amber">
                              Same name as line {row.duplicate_of_line}
                            </span>
                          )}
                        </div>
                      ),
                    },
                    {
                      id: 'status',
                      header: 'Status',
                      cell: (row) => (
                        <div>
                          <span
                            className={
                              row.status === 'unclear' ? 'font-semibold text-soma-amber' : undefined
                            }
                          >
                            {statusLabel(row)}
                          </span>
                          {row.status === 'found' && row.match && (
                            <span className="block text-soma-sm text-soma-muted">
                              {row.match.brand_name} ({row.match.generic_salt})
                            </span>
                          )}
                          {row.not_checked && (
                            <span className="block text-soma-sm text-soma-amber">Not checked</span>
                          )}
                        </div>
                      ),
                    },
                    {
                      id: 'choice',
                      header: 'Your choice',
                      cell: (row) => (
                        <SelectField
                          label={`Line ${row.line} action`}
                          value={choices[row.line] ?? 'skip'}
                          onChange={(e) =>
                            setChoices((prev) => ({ ...prev, [row.line]: e.target.value }))
                          }
                        >
                          {row.status === 'found' && row.match && (
                            <option value={`use:${row.match.id}`}>Save to My medicines</option>
                          )}
                          {row.status === 'unclear' &&
                            row.candidates.map((cand) => (
                              <option key={cand.id} value={`use:${cand.id}`}>
                                Use: {cand.brand_name} ({cand.generic_salt})
                              </option>
                            ))}
                          {(row.status === 'new' || row.status === 'unclear') && (
                            <option value="new">Add as new for this clinic</option>
                          )}
                          <option value="skip">Skip</option>
                        </SelectField>
                      ),
                    },
                  ]}
                />
              </div>
            )}
          </>
        )}

        {step === 'done' && result && (
          <div className="flex flex-col gap-2 bg-soma-wash p-4 text-soma-md tabular-nums">
            <p>
              <strong>{result.added_custom}</strong> new medicines added for this clinic only.
            </p>
            <p>
              <strong>{result.added_formulary}</strong> added to My medicines across{' '}
              {result.doctor_count} doctor{result.doctor_count === 1 ? '' : 's'}.
            </p>
            {result.already_present > 0 && (
              <p className="text-soma-muted">
                {result.already_present} already saved — nothing added twice.
              </p>
            )}
            {result.skipped > 0 && <p className="text-soma-muted">{result.skipped} skipped.</p>}
            {result.not_checked_count > 0 && (
              <p className="text-soma-amber">
                {result.not_checked_count} new entries have no known salt and show Not checked.
              </p>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
