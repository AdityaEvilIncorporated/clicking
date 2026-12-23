import type { SafetyAlert } from '@clinic-os/safety';
import type { Duration, Frequency, Route, RxDraftDrug } from '@clinic-os/schemas';
import type { Candidate, MedReview, ScribeDraft } from '@clinic-os/scribe';
import { cn } from '@clinic-os/ui';
import { AlertTriangle, Check, ChevronDown, Info, Plus, X } from 'lucide-react';
import { Fragment, useEffect, useRef, useState } from 'react';
import {
  formatDurationShort,
  safetyAlertKey,
  searchDrugs,
  type DrugSearchMatchDto,
} from '../../lib/consult-api';

export interface ConsultMedicationsTableProps {
  medications: RxDraftDrug[];
  aiDraft: ScribeDraft | null;
  safetyAlerts: SafetyAlert[];
  overrides: Readonly<Record<string, string>>;
  confirmedUngrounded: ReadonlySet<number>;
  unconfirmedUngroundedIndexes: readonly number[];
  /** Copied Repeat Last Rx medication indexes still awaiting doctor tap-to-confirm (T-023). */
  unconfirmedRepeatedDoses?: ReadonlySet<number>;
  onChangeMedications: (next: RxDraftDrug[]) => void;
  onConfirmUngrounded: (index: number) => void;
  onConfirmRepeatedDose?: (index: number) => void;
  onRemoveMedication: (index: number) => void;
  onSetOverride: (alertKey: string, reason: string) => void;
  onClearOverride: (alertKey: string) => void;
  /** Optional ref to focus the Add medicine input programmatically. */
  addInputRef?: React.RefObject<HTMLInputElement | null>;
}

type PopoverId =
  | `${number}:candidate`
  | `${number}:salt`
  | `${number}:dose`
  | `${number}:frequency`
  | `${number}:timing`
  | `${number}:duration`
  | `${number}:quote`;

const FREQUENCY_OPTIONS: readonly { value: Frequency; label: string }[] = [
  { value: '0-0-1', label: '0-0-1 (Night)' },
  { value: '1-0-1', label: '1-0-1' },
  { value: '1-1-1', label: '1-1-1' },
  { value: '1-0-0', label: '1-0-0' },
  { value: 'OD', label: 'OD' },
  { value: 'BD', label: 'BD' },
  { value: 'TDS', label: 'TDS' },
  { value: 'SOS', label: 'SOS' },
];

const DOSE_OPTIONS: readonly string[] = [
  '1 tablet',
  '0.5 tablet',
  '2 tablets',
  '1 capsule',
  '5 ml',
  '10 ml',
  '1 puff',
];

const TIMING_OPTIONS: readonly { value: string | null; label: string }[] = [
  { value: 'after food', label: 'After food' },
  { value: 'before food', label: 'Before food' },
  { value: 'at bedtime', label: 'At bedtime' },
  { value: 'empty stomach', label: 'Empty stomach' },
  { value: 'with water', label: 'With water' },
  { value: null, label: 'None' },
];

const DURATION_OPTIONS: readonly { value: Duration; label: string }[] = [
  { value: { value: 3, unit: 'days' }, label: '3d' },
  { value: { value: 5, unit: 'days' }, label: '5d' },
  { value: { value: 7, unit: 'days' }, label: '7d' },
  { value: { value: 14, unit: 'days' }, label: '14d' },
  { value: { value: 30, unit: 'days' }, label: '30d' },
  { value: 'CONTINUE', label: 'Continue' },
];

function formatTimingLabel(instructions: string | null): string {
  if (!instructions) return 'Timing';
  const trimmed = instructions.trim();
  if (!trimmed) return 'Timing';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function inferRoute(dosageForm: string | null): Route {
  const f = (dosageForm ?? '').toLowerCase();
  if (f.includes('cream') || f.includes('ointment') || f.includes('gel') || f.includes('lotion')) {
    return 'topical';
  }
  if (f.includes('inhal') || f.includes('rotacap') || f.includes('neb')) return 'inhalation';
  if (f.includes('nasal')) return 'nasal';
  if (f.includes('eye') || f.includes('ophthalm')) return 'ophthalmic';
  if (f.includes('ear') || f.includes('otic')) return 'otic';
  if (f.includes('inject') || f.includes('iv')) return 'intravenous';
  if (f.includes('im')) return 'intramuscular';
  return 'oral';
}

function findReviewForMed(
  aiDraft: ScribeDraft | null,
  med: RxDraftDrug,
  index: number,
): MedReview | null {
  if (!aiDraft) return null;
  const quote = (med.source_quote ?? '').trim().toLowerCase();
  if (quote) {
    const byQuote = aiDraft.rx.medications.findIndex(
      (m) => (m.source_quote ?? '').trim().toLowerCase() === quote,
    );
    if (byQuote >= 0) return aiDraft.review[byQuote] ?? null;
  }
  const brand = (med.brand ?? '').trim().toLowerCase();
  if (brand) {
    const byBrand = aiDraft.rx.medications.findIndex(
      (m) => (m.brand ?? '').trim().toLowerCase() === brand,
    );
    if (byBrand >= 0) return aiDraft.review[byBrand] ?? null;
  }
  if (index < aiDraft.review.length && aiDraft.rx.medications[index]) {
    const orig = aiDraft.rx.medications[index];
    if (
      orig &&
      (orig.brand ?? '').trim().toLowerCase() === brand &&
      (orig.generic_salt ?? '').trim().toLowerCase() ===
        (med.generic_salt ?? '').trim().toLowerCase()
    ) {
      return aiDraft.review[index] ?? null;
    }
  }
  return null;
}

function describeSafetyAlert(alert: SafetyAlert): string {
  switch (alert.code) {
    case 'ALLERGY':
      return `Allergy alert: matches recorded ${alert.allergen ?? 'allergen'} allergy.`;
    case 'MAX_DAILY_DOSE':
      return `Max daily dose exceeded for ${alert.salt ?? 'salt'}${
        alert.total_mg !== undefined && alert.limit_mg !== undefined
          ? ` (${alert.total_mg} mg/day > ${alert.limit_mg} mg limit)`
          : ''
      }.`;
    case 'DUPLICATE_SALT':
      return `Duplicate salt: ${alert.salt ?? 'active ingredient'} appears in multiple rows.`;
    case 'PEDIATRIC_WEIGHT_MISSING':
      return 'Paediatric dosing check: enter patient weight in header to verify mg/kg limits.';
    case 'SCHEDULE_H1':
      return 'Schedule H1 medicine — maintain dispensary register entry.';
    case 'SCHEDULE_X':
      return 'Schedule X medicine — retain duplicate prescription copy.';
  }
}

function formatBrandWithStrength(brandName: string, strength: string | null): string {
  if (!strength) return brandName;
  const normBrand = brandName.toLowerCase();
  const normStrength = strength.toLowerCase().trim();
  if (normBrand.includes(normStrength)) return brandName;
  const digitsMatch = /^\d+(?:\.\d+)?/.exec(normStrength);
  if (digitsMatch?.[0] && new RegExp(`\\b${digitsMatch[0]}\\b`).test(normBrand)) {
    return brandName;
  }
  return `${brandName} ${strength}`.trim();
}

export function ConsultMedicationsTable({
  medications,
  aiDraft,
  safetyAlerts,
  overrides,
  unconfirmedUngroundedIndexes,
  unconfirmedRepeatedDoses,
  onChangeMedications,
  onConfirmUngrounded,
  onConfirmRepeatedDose,
  onRemoveMedication,
  onSetOverride,
  onClearOverride,
  addInputRef,
}: ConsultMedicationsTableProps) {
  const [openPopover, setOpenPopover] = useState<PopoverId | null>(null);
  const [resolvedAmberKeys, setResolvedAmberKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [customSaltDraft, setCustomSaltDraft] = useState('');
  const [customDoseDraft, setCustomDoseDraft] = useState('');
  const [overrideInputs, setOverrideInputs] = useState<Record<string, string>>({});
  const [editingOverrideKey, setEditingOverrideKey] = useState<string | null>(null);

  // Drug master typeahead state
  const [addQuery, setAddQuery] = useState('');
  const [drugMatches, setDrugMatches] = useState<DrugSearchMatchDto[]>([]);
  const [searchingDrugs, setSearchingDrugs] = useState(false);
  const [showAddDropdown, setShowAddDropdown] = useState(false);

  const tableContainerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenPopover(null);
        setShowAddDropdown(false);
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      if (
        tableContainerRef.current &&
        e.target instanceof Node &&
        !tableContainerRef.current.contains(e.target)
      ) {
        setOpenPopover(null);
        setShowAddDropdown(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, []);

  useEffect(() => {
    const trimmed = addQuery.trim();
    if (trimmed.length < 2) {
      setDrugMatches([]);
      setSearchingDrugs(false);
      return;
    }
    let cancelled = false;
    setSearchingDrugs(true);
    const timer = window.setTimeout(() => {
      void searchDrugs(trimmed)
        .then((matches) => {
          if (!cancelled) setDrugMatches(matches);
        })
        .catch(() => {
          if (!cancelled) setDrugMatches([]);
        })
        .finally(() => {
          if (!cancelled) setSearchingDrugs(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [addQuery]);

  const updateRow = (index: number, patch: Partial<RxDraftDrug>) => {
    const next = medications.map((m, idx) => (idx === index ? { ...m, ...patch } : m));
    onChangeMedications(next);
    if (
      unconfirmedRepeatedDoses?.has(index) &&
      ('dose' in patch || 'frequency' in patch || 'duration' in patch)
    ) {
      onConfirmRepeatedDose?.(index);
    }
  };

  const togglePopover = (id: PopoverId) => {
    setOpenPopover((prev) => (prev === id ? null : id));
  };

  const handlePickCandidate = (index: number, med: RxDraftDrug, candidate: Candidate) => {
    const nextBrand = candidate.brand;
    const nextSalt = candidate.generic_salt ?? med.generic_salt;
    updateRow(index, { brand: nextBrand, generic_salt: nextSalt });
    setResolvedAmberKeys((prev) => {
      const next = new Set(prev);
      next.add(`${index}:${nextBrand.toLowerCase()}`);
      return next;
    });
    setOpenPopover(null);
  };

  const handleAddFromMatch = (hit: DrugSearchMatchDto) => {
    const displayBrand = formatBrandWithStrength(hit.brand_name, hit.strength);
    const newMed: RxDraftDrug = {
      brand: displayBrand,
      generic_salt: hit.generic_salt,
      dose: null,
      frequency: null,
      duration: null,
      route: inferRoute(hit.dosage_form),
      instructions: 'after food',
      source_quote: null,
      confidence: null,
    };
    onChangeMedications([...medications, newMed]);
    setAddQuery('');
    setDrugMatches([]);
    setShowAddDropdown(false);
  };

  const handleAddManual = () => {
    const trimmed = addQuery.trim();
    if (!trimmed) return;
    const newMed: RxDraftDrug = {
      brand: trimmed,
      generic_salt: null,
      dose: null,
      frequency: null,
      duration: null,
      route: 'oral',
      instructions: 'after food',
      source_quote: null,
      confidence: null,
    };
    onChangeMedications([...medications, newMed]);
    setAddQuery('');
    setDrugMatches([]);
    setShowAddDropdown(false);
  };

  const unconfirmedSet = new Set(unconfirmedUngroundedIndexes);

  // Map each safety alert to its primary medication row index (first index) so multi-row alerts render once.
  const alertsByRow = new Map<number, SafetyAlert[]>();
  const globalAlerts: SafetyAlert[] = [];
  for (const alert of safetyAlerts) {
    const anchor = alert.indexes[0];
    if (anchor !== undefined && anchor >= 0 && anchor < medications.length) {
      const list = alertsByRow.get(anchor) ?? [];
      list.push(alert);
      alertsByRow.set(anchor, list);
    } else {
      globalAlerts.push(alert);
    }
  }

  return (
    <section
      ref={tableContainerRef}
      aria-label="Medications"
      className="bg-light-surface border border-light-outline-variant rounded-lg overflow-visible"
    >
      <table className="w-full text-left border-collapse">
        <thead>
          <tr className="border-b border-light-outline-variant">
            <th className="py-gutter-md px-gutter-lg font-label text-label-sm text-light-on-surface-variant">
              Medicine
            </th>
            <th className="py-gutter-md px-gutter-sm font-label text-label-sm text-light-on-surface-variant w-32">
              Frequency
            </th>
            <th className="py-gutter-md px-gutter-sm font-label text-label-sm text-light-on-surface-variant w-32">
              Timing
            </th>
            <th className="py-gutter-md px-gutter-sm font-label text-label-sm text-light-on-surface-variant w-24">
              Days
            </th>
            <th className="py-gutter-md px-gutter-md w-10">
              <span className="sr-only">Remove</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-light-outline-variant">
          {medications.map((med, index) => {
            const review = findReviewForMed(aiDraft, med, index);
            const displayName = med.brand ?? med.generic_salt ?? 'Medicine';
            const amberKey = `${index}:${displayName.toLowerCase()}`;
            const isAmber =
              Boolean(review) &&
              (review?.status === 'AMBER' || review?.flags.includes('LOW_MATCH')) &&
              !resolvedAmberKeys.has(amberKey);
            const isUnconfirmedUngrounded = unconfirmedSet.has(index);
            const isUnconfirmedRepeated = unconfirmedRepeatedDoses?.has(index) ?? false;
            const rowAlerts = alertsByRow.get(index) ?? [];
            const candidates = review?.candidates ?? [];

            const candidatePopoverId: PopoverId = `${index}:candidate`;
            const saltPopoverId: PopoverId = `${index}:salt`;
            const dosePopoverId: PopoverId = `${index}:dose`;
            const freqPopoverId: PopoverId = `${index}:frequency`;
            const timingPopoverId: PopoverId = `${index}:timing`;
            const durationPopoverId: PopoverId = `${index}:duration`;
            const quotePopoverId: PopoverId = `${index}:quote`;

            return (
              <Fragment key={`${index}-${displayName}`}>
                <tr className="group" data-med-row={index}>
                  {/* Column 1: Medicine name + generic salt + dose */}
                  <td className="py-gutter-md px-gutter-lg align-top">
                    <div className="relative flex items-center gap-1.5">
                      {isAmber ? (
                        <button
                          type="button"
                          onClick={() => togglePopover(candidatePopoverId)}
                          className="text-left font-label text-label-lg text-light-on-surface underline decoration-safety-amber decoration-2 underline-offset-4 hover:text-clinical-teal transition-colors duration-state-change"
                          aria-expanded={openPopover === candidatePopoverId}
                        >
                          {displayName}
                        </button>
                      ) : (
                        <span className="font-label text-label-lg text-light-on-surface">
                          {displayName}
                        </span>
                      )}

                      {/* Quiet hover/focus info button for spoken source_quote — ZERO Verified badges */}
                      {med.source_quote && (
                        <button
                          type="button"
                          onClick={() => togglePopover(quotePopoverId)}
                          aria-label={`View source quote for ${displayName}`}
                          aria-expanded={openPopover === quotePopoverId}
                          className="p-0.5 rounded text-light-outline opacity-40 group-hover:opacity-100 focus-visible:opacity-100 hover:text-light-on-surface transition-opacity duration-state-change"
                        >
                          <Info className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}

                      {/* Quiet 1-line source quote popover */}
                      {openPopover === quotePopoverId && med.source_quote && (
                        <div
                          role="tooltip"
                          className="absolute left-0 top-7 z-30 max-w-sm bg-light-surface border border-light-outline-variant rounded-lg px-gutter-md py-gutter-sm font-body text-body-sm text-light-on-surface-variant shadow-card anim-surface-enter"
                        >
                          “{med.source_quote}”
                        </div>
                      )}

                      {/* AMBER top-3 candidate picker */}
                      {openPopover === candidatePopoverId && (
                        <div
                          role="listbox"
                          aria-label={`Suggested matches for ${displayName}`}
                          className="absolute left-0 top-7 z-30 w-72 bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xs shadow-card anim-surface-enter flex flex-col gap-0.5"
                        >
                          <div className="px-gutter-sm py-1 font-label text-label-sm text-light-on-surface-variant">
                            Confirm medicine match
                          </div>
                          {candidates.length > 0 ? (
                            candidates.slice(0, 3).map((cand) => (
                              <button
                                key={`${cand.drug_id ?? cand.brand}`}
                                type="button"
                                onClick={() => handlePickCandidate(index, med, cand)}
                                className="w-full text-left px-gutter-sm py-gutter-xs rounded hover:bg-light-surface-container flex flex-col"
                              >
                                <span className="font-label text-label-sm text-light-on-surface">
                                  {cand.brand}
                                </span>
                                {cand.generic_salt && (
                                  <span className="font-body text-body-sm text-light-on-surface-variant">
                                    {cand.generic_salt}
                                  </span>
                                )}
                              </button>
                            ))
                          ) : (
                            <p className="px-gutter-sm py-gutter-xs font-body text-body-sm text-light-on-surface-variant">
                              No master suggestions — verify brand & salt below.
                            </p>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setResolvedAmberKeys((prev) => {
                                const next = new Set(prev);
                                next.add(amberKey);
                                return next;
                              });
                              setOpenPopover(null);
                            }}
                            className="mt-1 border-t border-light-outline-variant pt-1.5 px-gutter-sm py-1 text-left font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface"
                          >
                            Keep “{displayName}” as typed
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Second line: generic salt + dose (plain text when present, soft-red cell ONLY when missing) */}
                    <div className="mt-0.5 flex flex-wrap items-center gap-gutter-xs">
                      <div className="relative inline-flex items-center">
                        {med.generic_salt === null ? (
                          <button
                            type="button"
                            data-missing-field="generic_salt"
                            onClick={() => {
                              setCustomSaltDraft('');
                              togglePopover(saltPopoverId);
                            }}
                            className="min-h-[30px] px-gutter-sm rounded border border-safety-red bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm inline-flex items-center gap-1 whitespace-nowrap"
                          >
                            <span>Select salt</span>
                            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setCustomSaltDraft(med.generic_salt ?? '');
                              togglePopover(saltPopoverId);
                            }}
                            className="text-left font-body text-body-sm text-light-on-surface-variant hover:text-light-on-surface"
                          >
                            {med.generic_salt}
                          </button>
                        )}

                        {openPopover === saltPopoverId && (
                          <div className="absolute left-0 top-9 z-30 w-64 bg-light-surface border border-light-outline-variant rounded-lg p-gutter-sm shadow-card anim-surface-enter flex flex-col gap-gutter-xs">
                            {candidates.length > 0 && (
                              <div className="flex flex-col gap-0.5 pb-gutter-xs border-b border-light-outline-variant">
                                {candidates.slice(0, 3).map((cand) =>
                                  cand.generic_salt ? (
                                    <button
                                      key={`salt-${cand.drug_id ?? cand.brand}`}
                                      type="button"
                                      onClick={() => {
                                        updateRow(index, { generic_salt: cand.generic_salt });
                                        setOpenPopover(null);
                                      }}
                                      className="text-left px-gutter-sm py-1 rounded hover:bg-light-surface-container font-body text-body-sm text-light-on-surface"
                                    >
                                      {cand.generic_salt}
                                    </button>
                                  ) : null,
                                )}
                              </div>
                            )}
                            <div className="flex items-center gap-gutter-xs">
                              <input
                                type="text"
                                value={customSaltDraft}
                                onChange={(e) => setCustomSaltDraft(e.target.value)}
                                placeholder="e.g. Paracetamol 650 mg"
                                className="flex-1 min-w-0 h-8 px-gutter-sm rounded border border-light-outline-variant font-body text-body-sm text-light-on-surface focus:border-light-primary focus:ring-0"
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' && customSaltDraft.trim()) {
                                    e.preventDefault();
                                    updateRow(index, { generic_salt: customSaltDraft.trim() });
                                    setOpenPopover(null);
                                  }
                                }}
                              />
                              <button
                                type="button"
                                disabled={!customSaltDraft.trim()}
                                onClick={() => {
                                  if (!customSaltDraft.trim()) return;
                                  updateRow(index, { generic_salt: customSaltDraft.trim() });
                                  setOpenPopover(null);
                                }}
                                className="h-8 px-gutter-sm rounded bg-clinical-teal text-light-on-primary disabled:opacity-40 font-label text-label-sm"
                              >
                                Set
                              </button>
                            </div>
                          </div>
                        )}
                      </div>

                      {med.generic_salt !== null && med.dose !== null && (
                        <span className="text-light-outline" aria-hidden="true">
                          ·
                        </span>
                      )}

                      <div className="relative inline-flex items-center">
                        {med.dose === null ? (
                          <button
                            type="button"
                            data-missing-field="dose"
                            onClick={() => {
                              setCustomDoseDraft('');
                              togglePopover(dosePopoverId);
                            }}
                            className="min-h-[30px] px-gutter-sm rounded border border-safety-red bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm inline-flex items-center gap-1 whitespace-nowrap"
                          >
                            <span>Select dose</span>
                            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setCustomDoseDraft(med.dose ?? '');
                              togglePopover(dosePopoverId);
                            }}
                            className="font-body text-body-sm text-light-on-surface-variant hover:text-light-on-surface tabular-nums"
                          >
                            {med.dose}
                          </button>
                        )}

                        {openPopover === dosePopoverId && (
                          <div
                            role="listbox"
                            aria-label="Dose options"
                            className="absolute left-0 top-9 z-30 w-48 bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xs shadow-card anim-surface-enter flex flex-col gap-0.5"
                          >
                            {DOSE_OPTIONS.map((opt) => (
                              <button
                                key={opt}
                                type="button"
                                onClick={() => {
                                  updateRow(index, { dose: opt });
                                  setOpenPopover(null);
                                }}
                                className="text-left px-gutter-sm py-gutter-xs rounded hover:bg-light-surface-container font-body text-body-sm text-light-on-surface tabular-nums"
                              >
                                {opt}
                              </button>
                            ))}
                            <div className="mt-1 pt-1 border-t border-light-outline-variant flex items-center gap-1 px-1">
                              <input
                                type="text"
                                value={customDoseDraft}
                                onChange={(e) => setCustomDoseDraft(e.target.value)}
                                placeholder="Custom dose..."
                                className="flex-1 min-w-0 h-7 px-1.5 rounded border border-light-outline-variant font-body text-body-sm focus:border-light-primary focus:ring-0"
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' && customDoseDraft.trim()) {
                                    e.preventDefault();
                                    updateRow(index, { dose: customDoseDraft.trim() });
                                    setOpenPopover(null);
                                  }
                                }}
                              />
                              <button
                                type="button"
                                disabled={!customDoseDraft.trim()}
                                onClick={() => {
                                  if (!customDoseDraft.trim()) return;
                                  updateRow(index, { dose: customDoseDraft.trim() });
                                  setOpenPopover(null);
                                }}
                                className="h-7 px-2 rounded bg-clinical-teal text-light-on-primary disabled:opacity-40 font-label text-label-sm"
                              >
                                Set
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </td>

                  {/* Column 2: Frequency */}
                  <td className="py-gutter-md px-gutter-sm align-top relative">
                    {med.frequency === null ? (
                      <button
                        type="button"
                        data-missing-field="frequency"
                        onClick={() => togglePopover(freqPopoverId)}
                        className="min-h-[36px] px-gutter-sm rounded border border-safety-red bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm tabular-nums whitespace-nowrap inline-flex items-center gap-1"
                      >
                        <span>Select freq</span>
                        <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => togglePopover(freqPopoverId)}
                        className="min-h-[36px] px-gutter-sm rounded hover:bg-light-surface-container font-body text-body-sm text-light-on-surface tabular-nums whitespace-nowrap inline-flex items-center gap-1"
                      >
                        <span>{med.frequency}</span>
                        <ChevronDown
                          className="w-3.5 h-3.5 text-light-outline"
                          aria-hidden="true"
                        />
                      </button>
                    )}

                    {openPopover === freqPopoverId && (
                      <div className="absolute left-gutter-sm top-14 w-40 bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xs z-30 shadow-card anim-surface-enter flex flex-col">
                        {FREQUENCY_OPTIONS.map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => {
                              updateRow(index, { frequency: opt.value });
                              setOpenPopover(null);
                            }}
                            className="text-left px-gutter-sm py-gutter-xs rounded hover:bg-light-surface-container font-body text-body-sm text-light-on-surface tabular-nums"
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </td>

                  {/* Column 3: Timing (instructions) */}
                  <td className="py-gutter-md px-gutter-sm align-top relative">
                    <button
                      type="button"
                      onClick={() => togglePopover(timingPopoverId)}
                      className={cn(
                        'min-h-[36px] px-gutter-sm rounded hover:bg-light-surface-container font-body text-body-sm whitespace-nowrap inline-flex items-center gap-1',
                        med.instructions ? 'text-light-on-surface' : 'text-light-outline',
                      )}
                    >
                      <span>{formatTimingLabel(med.instructions)}</span>
                      <ChevronDown className="w-3.5 h-3.5 text-light-outline" aria-hidden="true" />
                    </button>

                    {openPopover === timingPopoverId && (
                      <div className="absolute left-gutter-sm top-14 w-40 bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xs z-30 shadow-card anim-surface-enter flex flex-col">
                        {TIMING_OPTIONS.map((opt) => (
                          <button
                            key={opt.label}
                            type="button"
                            onClick={() => {
                              updateRow(index, { instructions: opt.value });
                              setOpenPopover(null);
                            }}
                            className="text-left px-gutter-sm py-gutter-xs rounded hover:bg-light-surface-container font-body text-body-sm text-light-on-surface"
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </td>

                  {/* Column 4: Days (duration) */}
                  <td className="py-gutter-md px-gutter-sm align-top relative">
                    {med.duration === null ? (
                      <button
                        type="button"
                        data-missing-field="duration"
                        onClick={() => togglePopover(durationPopoverId)}
                        className="min-h-[36px] px-gutter-sm rounded border border-safety-red bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm tabular-nums whitespace-nowrap inline-flex items-center gap-1"
                      >
                        <span>Select days</span>
                        <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => togglePopover(durationPopoverId)}
                        className="min-h-[36px] px-gutter-sm rounded hover:bg-light-surface-container font-body text-body-sm text-light-on-surface tabular-nums whitespace-nowrap inline-flex items-center gap-1"
                      >
                        <span>{formatDurationShort(med.duration)}</span>
                        <ChevronDown
                          className="w-3.5 h-3.5 text-light-outline"
                          aria-hidden="true"
                        />
                      </button>
                    )}

                    {openPopover === durationPopoverId && (
                      <div className="absolute right-gutter-sm top-14 w-32 bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xs z-30 shadow-card anim-surface-enter flex flex-col">
                        {DURATION_OPTIONS.map((opt) => (
                          <button
                            key={opt.label}
                            type="button"
                            onClick={() => {
                              updateRow(index, { duration: opt.value });
                              setOpenPopover(null);
                            }}
                            className="text-left px-gutter-sm py-gutter-xs rounded hover:bg-light-surface-container font-body text-body-sm text-light-on-surface tabular-nums"
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </td>

                  {/* Column 5: Remove */}
                  <td className="py-gutter-md px-gutter-md text-right align-top">
                    <button
                      type="button"
                      onClick={() => {
                        setResolvedAmberKeys(new Set());
                        setOverrideInputs({});
                        onRemoveMedication(index);
                      }}
                      aria-label={`Remove ${displayName}`}
                      className="min-h-[36px] min-w-[28px] inline-flex items-center justify-center rounded text-light-outline hover:text-light-on-surface hover:bg-light-surface-container transition-colors duration-state-change"
                    >
                      <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </td>
                </tr>

                {/* Repeated Rx tap-to-confirm dose prompt (T-023: never auto-approves) */}
                {isUnconfirmedRepeated && (
                  <tr className="bg-safety-amber-bg/50" data-repeated-dose-row={index}>
                    <td colSpan={5} className="px-gutter-lg py-gutter-sm">
                      <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                        <span className="font-body text-body-sm text-on-safety-amber-bg flex items-center gap-1.5">
                          <AlertTriangle
                            className="w-3.5 h-3.5 text-safety-amber shrink-0"
                            aria-hidden="true"
                          />
                          <span>
                            Copied from previous Rx — tap to confirm dose before approval.
                          </span>
                        </span>
                        <button
                          type="button"
                          data-confirm-repeated-dose={index}
                          aria-label={`Confirm dose for ${displayName}`}
                          onClick={() => onConfirmRepeatedDose?.(index)}
                          className="min-h-[32px] px-gutter-md rounded border border-safety-amber/50 bg-light-surface text-on-safety-amber-bg hover:bg-safety-amber-bg font-label text-label-sm inline-flex items-center gap-1.5 transition-colors duration-state-change"
                        >
                          <Check className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Confirm dose</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                )}

                {/* RED Ungrounded explicit Keep / Remove prompt */}
                {isUnconfirmedUngrounded && (
                  <tr className="bg-safety-red-bg/50" data-ungrounded-row={index}>
                    <td colSpan={5} className="px-gutter-lg py-gutter-sm">
                      <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                        <span className="font-body text-body-sm text-on-safety-red-bg flex items-center gap-1.5">
                          <AlertTriangle
                            className="w-3.5 h-3.5 text-safety-red shrink-0"
                            aria-hidden="true"
                          />
                          <span>
                            Not grounded in transcript — confirm keeping or remove before approval.
                          </span>
                        </span>
                        <div className="flex items-center gap-gutter-sm">
                          <button
                            type="button"
                            onClick={() => onConfirmUngrounded(index)}
                            className="min-h-[32px] px-gutter-md rounded border border-safety-red/40 bg-light-surface text-on-safety-red-bg hover:bg-safety-red-bg font-label text-label-sm transition-colors duration-state-change"
                          >
                            Keep
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveMedication(index)}
                            className="min-h-[32px] px-gutter-md rounded bg-safety-red text-on-safety-red hover:opacity-95 font-label text-label-sm transition-opacity duration-state-change"
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    </td>
                  </tr>
                )}

                {/* Deterministic Safety Alerts (D-015) attached to this row */}
                {rowAlerts.map((alert) => {
                  const key = safetyAlertKey(alert);
                  const savedReason = overrides[key];
                  const isOverridden = Boolean(savedReason && savedReason.trim().length >= 3);
                  const isEditing = editingOverrideKey === key || !isOverridden;
                  const draftReason = overrideInputs[key] ?? savedReason ?? '';

                  if (alert.severity === 'block') {
                    return (
                      <tr
                        key={key}
                        className="bg-safety-red-bg/60"
                        data-safety-alert={alert.code}
                        data-safety-severity="block"
                      >
                        <td colSpan={5} className="px-gutter-lg py-gutter-sm">
                          <div className="flex flex-col gap-gutter-sm">
                            <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                              <span className="font-label text-label-sm text-on-safety-red-bg flex items-center gap-1.5">
                                <AlertTriangle
                                  className="w-3.5 h-3.5 text-safety-red shrink-0"
                                  aria-hidden="true"
                                />
                                <span>{describeSafetyAlert(alert)}</span>
                              </span>
                              <button
                                type="button"
                                onClick={() => onRemoveMedication(index)}
                                className="font-label text-label-sm text-safety-red hover:underline"
                              >
                                Remove medicine
                              </button>
                            </div>

                            {isOverridden && !isEditing ? (
                              <div className="flex items-center justify-between gap-gutter-sm text-body-sm text-on-safety-red-bg">
                                <span className="inline-flex items-center gap-1.5">
                                  <Check
                                    className="w-3.5 h-3.5 text-safety-green"
                                    aria-hidden="true"
                                  />
                                  <span>Override recorded: {savedReason}</span>
                                </span>
                                <div className="flex items-center gap-gutter-sm">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOverrideInputs((prev) => ({
                                        ...prev,
                                        [key]: savedReason ?? '',
                                      }));
                                      setEditingOverrideKey(key);
                                    }}
                                    className="font-label text-label-sm underline"
                                  >
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onClearOverride(key);
                                      setEditingOverrideKey(null);
                                    }}
                                    className="font-label text-label-sm underline"
                                  >
                                    Clear
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center gap-gutter-sm">
                                <input
                                  type="text"
                                  value={draftReason}
                                  onChange={(e) =>
                                    setOverrideInputs((prev) => ({
                                      ...prev,
                                      [key]: e.target.value,
                                    }))
                                  }
                                  aria-label={`Override reason for ${alert.code}`}
                                  placeholder="Doctor override reason (min 3 chars)..."
                                  className="flex-1 min-w-[200px] min-h-[34px] px-gutter-sm rounded border border-safety-red/40 bg-light-surface font-body text-body-sm text-light-on-surface focus:border-light-primary focus:ring-0"
                                />
                                <button
                                  type="button"
                                  disabled={draftReason.trim().length < 3}
                                  onClick={() => {
                                    const trimmed = draftReason.trim();
                                    if (trimmed.length < 3) return;
                                    onSetOverride(key, trimmed);
                                    setEditingOverrideKey(null);
                                  }}
                                  className="min-h-[34px] px-gutter-md rounded bg-safety-red text-on-safety-red disabled:opacity-40 font-label text-label-sm transition-opacity duration-state-change"
                                >
                                  Confirm override
                                </button>
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  }

                  // warn / info: quiet 1-line inline note (never blocks approval)
                  return (
                    <tr
                      key={key}
                      className="bg-light-surface-container-low"
                      data-safety-alert={alert.code}
                      data-safety-severity={alert.severity}
                    >
                      <td colSpan={5} className="px-gutter-lg py-gutter-xs">
                        <p
                          className={cn(
                            'font-body text-body-sm',
                            alert.severity === 'warn'
                              ? 'text-safety-amber'
                              : 'text-light-on-surface-variant',
                          )}
                        >
                          {describeSafetyAlert(alert)}
                        </p>
                      </td>
                    </tr>
                  );
                })}
              </Fragment>
            );
          })}

          {/* Global non-row alerts (e.g. PEDIATRIC_WEIGHT_MISSING with empty indexes) */}
          {globalAlerts.map((alert) => (
            <tr
              key={safetyAlertKey(alert)}
              className="bg-light-surface-container-low"
              data-safety-alert={alert.code}
              data-safety-severity={alert.severity}
            >
              <td colSpan={5} className="px-gutter-lg py-gutter-xs">
                <p className="font-body text-body-sm text-safety-amber">
                  {describeSafetyAlert(alert)}
                </p>
              </td>
            </tr>
          ))}

          {/* Empty Typeahead Row */}
          <tr>
            <td colSpan={5} className="py-gutter-md px-gutter-lg relative">
              <input
                ref={addInputRef}
                type="text"
                value={addQuery}
                onFocus={() => setShowAddDropdown(true)}
                onChange={(e) => {
                  setAddQuery(e.target.value);
                  setShowAddDropdown(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && addQuery.trim()) {
                    e.preventDefault();
                    const first = drugMatches[0];
                    if (first) handleAddFromMatch(first);
                    else handleAddManual();
                  }
                }}
                placeholder="Add medicine..."
                aria-label="Add medicine"
                className="w-full border-0 p-0 focus:ring-0 font-body text-body-md text-light-on-surface placeholder:text-light-outline bg-transparent"
              />

              {showAddDropdown && addQuery.trim().length >= 2 && (
                <div
                  role="listbox"
                  aria-label="Medicine suggestions"
                  className="absolute left-gutter-lg right-gutter-lg top-full mt-1 z-30 bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xs shadow-card anim-surface-enter flex flex-col gap-0.5 max-h-64 overflow-y-auto"
                >
                  {searchingDrugs && (
                    <div className="px-gutter-sm py-gutter-xs font-body text-body-sm text-light-on-surface-variant">
                      Searching drug master…
                    </div>
                  )}
                  {!searchingDrugs &&
                    drugMatches.map((hit) => (
                      <button
                        key={hit.drug_id}
                        type="button"
                        onClick={() => handleAddFromMatch(hit)}
                        className="w-full text-left px-gutter-sm py-gutter-xs rounded hover:bg-light-surface-container flex items-center justify-between gap-gutter-sm"
                      >
                        <div className="min-w-0">
                          <div className="font-label text-label-sm text-light-on-surface truncate">
                            {formatBrandWithStrength(hit.brand_name, hit.strength)}
                          </div>
                          <div className="font-body text-body-sm text-light-on-surface-variant truncate">
                            {hit.generic_salt}
                          </div>
                        </div>
                        {(hit.schedule === 'H1' || hit.schedule === 'X') && (
                          <span className="font-mono text-mono-sm text-safety-amber shrink-0">
                            Sch {hit.schedule}
                          </span>
                        )}
                      </button>
                    ))}
                  <button
                    type="button"
                    onClick={handleAddManual}
                    className="w-full text-left px-gutter-sm py-gutter-xs rounded hover:bg-light-surface-container font-label text-label-sm text-clinical-teal inline-flex items-center gap-1.5 border-t border-light-outline-variant mt-0.5 pt-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Add “{addQuery.trim()}” manually</span>
                  </button>
                </div>
              )}
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}
