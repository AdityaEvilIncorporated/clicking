import { FileText, Pill, Plus, Search, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  formatTemplateSummary,
  type DrugSearchResult,
  type FormularyItem,
  type TemplateMedication,
  type TemplateRecord,
} from '../api/schemas';
import {
  addFormularyDrug,
  cloneTemplate,
  createTemplate,
  deleteTemplate,
  listFormulary,
  listTemplates,
  removeFormularyDrug,
  searchDrugs,
  updateTemplate,
} from './api-client';

type ActiveTab = 'proto' | 'meds';

interface DraftMedRow {
  brand: string;
  generic_salt: string;
  dose: string;
  frequency: string;
  duration_value: string;
  duration_unit: 'days' | 'weeks' | 'months';
  instructions: string;
}

const EMPTY_MED_ROW: DraftMedRow = {
  brand: '',
  generic_salt: '',
  dose: '',
  frequency: '',
  duration_value: '',
  duration_unit: 'days',
  instructions: '',
};

export interface TemplatesFormularyPageProps {
  initialTemplates?: TemplateRecord[];
  initialFormulary?: FormularyItem[];
  fetcher?: typeof fetch;
}

function splitLines(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function toDraftMedRow(m: TemplateMedication): DraftMedRow {
  const dur = m.duration && m.duration !== 'CONTINUE' ? m.duration : null;
  return {
    brand: m.brand ?? '',
    generic_salt: m.generic_salt ?? '',
    dose: m.dose ?? '',
    frequency: m.frequency ?? '',
    duration_value: dur ? String(dur.value) : '',
    duration_unit: dur ? dur.unit : 'days',
    instructions: m.instructions ?? '',
  };
}

function fromDraftMedRow(row: DraftMedRow): TemplateMedication | null {
  const brand = row.brand.trim() || null;
  const generic_salt = row.generic_salt.trim() || null;
  if (!brand && !generic_salt) return null;

  const dose = row.dose.trim() || null;
  const frequency = row.frequency.trim() || null;
  const rawDur = row.duration_value.trim();
  const parsedDur = rawDur ? Number.parseInt(rawDur, 10) : Number.NaN;
  const duration =
    Number.isInteger(parsedDur) && parsedDur > 0 && parsedDur <= 365
      ? { value: parsedDur, unit: row.duration_unit }
      : null;
  const instructions = row.instructions.trim() || null;

  return {
    brand,
    generic_salt,
    dose,
    frequency,
    duration,
    route: null,
    instructions,
  };
}

export function TemplatesFormularyPage({
  initialTemplates,
  initialFormulary,
  fetcher,
}: TemplatesFormularyPageProps = {}) {
  const [tab, setTab] = useState<ActiveTab>('proto');
  const [templates, setTemplates] = useState<TemplateRecord[]>(initialTemplates ?? []);
  const [formulary, setFormulary] = useState<FormularyItem[]>(initialFormulary ?? []);
  const [loading, setLoading] = useState<boolean>(
    initialTemplates === undefined || initialFormulary === undefined,
  );
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [tagFilter, setTagFilter] = useState('');

  // Protocol editor modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formTag, setFormTag] = useState('General');
  const [formComplaints, setFormComplaints] = useState('');
  const [formDiagnosis, setFormDiagnosis] = useState('');
  const [formAdvice, setFormAdvice] = useState('');
  const [formMeds, setFormMeds] = useState<DraftMedRow[]>([{ ...EMPTY_MED_ROW }]);
  const [formFollowUpDays, setFormFollowUpDays] = useState('');
  const [formFollowUpCondition, setFormFollowUpCondition] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Add Medicine modal state
  const [drugModalOpen, setDrugModalOpen] = useState(false);
  const [drugQuery, setDrugQuery] = useState('');
  const [drugResults, setDrugResults] = useState<DrugSearchResult[]>([]);
  const [searchingDrugs, setSearchingDrugs] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const [tplRes, formRes] = await Promise.all([
        listTemplates({}, fetcher),
        listFormulary('', fetcher),
      ]);
      setTemplates(tplRes.templates);
      setFormulary(formRes.items);
    } catch {
      setError('Could not load templates and formulary.');
    } finally {
      setLoading(false);
    }
  }, [fetcher]);

  useEffect(() => {
    if (initialTemplates !== undefined && initialFormulary !== undefined) return;
    void loadAll();
  }, [initialFormulary, initialTemplates, loadAll]);

  useEffect(() => {
    if (!drugModalOpen) return;
    let active = true;
    setSearchingDrugs(true);
    void searchDrugs(drugQuery, fetcher)
      .then((res) => {
        if (active) setDrugResults(res);
      })
      .catch(() => {
        if (active) setDrugResults([]);
      })
      .finally(() => {
        if (active) setSearchingDrugs(false);
      });
    return () => {
      active = false;
    };
  }, [drugModalOpen, drugQuery, fetcher]);

  const tags = useMemo(() => {
    const set = new Set<string>();
    for (const t of templates) {
      if (t.tag) set.add(t.tag);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [templates]);

  const filteredTemplates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return templates.filter((t) => {
      if (tagFilter && t.tag.toLowerCase() !== tagFilter.toLowerCase()) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.tag.toLowerCase().includes(q) ||
        formatTemplateSummary(t).toLowerCase().includes(q)
      );
    });
  }, [templates, query, tagFilter]);

  const filteredFormulary = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return formulary;
    return formulary.filter(
      (item) =>
        item.brand_name.toLowerCase().includes(q) || item.generic_salt.toLowerCase().includes(q),
    );
  }, [formulary, query]);

  const formularyDrugIds = useMemo(() => new Set(formulary.map((i) => i.drug_id)), [formulary]);

  const openCreateModal = () => {
    setEditingId(null);
    setFormName('');
    setFormTag('General');
    setFormComplaints('');
    setFormDiagnosis('');
    setFormAdvice('');
    setFormMeds([{ ...EMPTY_MED_ROW }]);
    setFormFollowUpDays('');
    setFormFollowUpCondition('');
    setFormError(null);
    setEditorOpen(true);
  };

  const openEditModal = (tpl: TemplateRecord) => {
    setEditingId(tpl.id);
    setFormName(tpl.name);
    setFormTag(tpl.tag);
    setFormComplaints(tpl.chief_complaints.join(', '));
    setFormDiagnosis(tpl.diagnosis.join(', '));
    setFormAdvice(tpl.advice.join(', '));
    setFormMeds(
      tpl.medications.length > 0 ? tpl.medications.map(toDraftMedRow) : [{ ...EMPTY_MED_ROW }],
    );
    setFormFollowUpDays(tpl.follow_up?.after_days ? String(tpl.follow_up.after_days) : '');
    setFormFollowUpCondition(tpl.follow_up?.condition ?? '');
    setFormError(null);
    setEditorOpen(true);
  };

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = formName.trim();
    if (!name) {
      setFormError('Protocol name is required.');
      return;
    }

    const medications = formMeds
      .map(fromDraftMedRow)
      .filter((m): m is TemplateMedication => m !== null);

    const parsedDays = formFollowUpDays.trim()
      ? Number.parseInt(formFollowUpDays.trim(), 10)
      : Number.NaN;
    const followUpDays =
      Number.isInteger(parsedDays) && parsedDays > 0 && parsedDays <= 365 ? parsedDays : null;
    const followUpCondition = formFollowUpCondition.trim() || null;
    const follow_up =
      followUpDays !== null || followUpCondition !== null
        ? { after_days: followUpDays, condition: followUpCondition }
        : null;

    const payload = {
      name,
      tag: formTag.trim() || 'General',
      chief_complaints: splitLines(formComplaints),
      diagnosis: splitLines(formDiagnosis),
      advice: splitLines(formAdvice),
      medications,
      follow_up,
    };

    setSaving(true);
    setFormError(null);
    try {
      if (editingId) {
        const updated = await updateTemplate(editingId, payload, fetcher);
        setTemplates((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      } else {
        const created = await createTemplate(payload, fetcher);
        setTemplates((prev) => [created, ...prev]);
      }
      setEditorOpen(false);
    } catch {
      setFormError('Could not save protocol. Check frequency format (e.g. 1-0-1, OD, SOS).');
    } finally {
      setSaving(false);
    }
  };

  const handleClone = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      const cloned = await cloneTemplate(id, fetcher);
      setTemplates((prev) => [cloned, ...prev]);
    } catch {
      setError('Could not clone protocol.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteTemplate = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await deleteTemplate(id, fetcher);
      setTemplates((prev) => prev.filter((t) => t.id !== id));
    } catch {
      setError('Could not delete protocol.');
    } finally {
      setBusyId(null);
    }
  };

  const handleAddDrug = async (drugId: string) => {
    setBusyId(drugId);
    setError(null);
    try {
      const added = await addFormularyDrug(drugId, fetcher);
      setFormulary((prev) => {
        if (prev.some((i) => i.drug_id === added.drug_id)) return prev;
        return [added, ...prev];
      });
    } catch {
      setError('Could not add medicine to formulary.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveDrug = async (drugId: string) => {
    setBusyId(drugId);
    setError(null);
    try {
      await removeFormularyDrug(drugId, fetcher);
      setFormulary((prev) => prev.filter((i) => i.drug_id !== drugId));
    } catch {
      setError('Could not remove medicine from formulary.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      data-dock-page="templates-formulary"
      className="flex-1 p-gutter-xl max-w-5xl mx-auto w-full flex flex-col gap-gutter-lg"
    >
      {/* Top segmented tabs + primary action matching Stitch A5 */}
      <div className="flex flex-wrap items-center justify-between gap-gutter-md">
        <div
          role="tablist"
          aria-label="Templates and formulary views"
          className="inline-flex items-center rounded bg-light-surface border border-light-outline-variant p-gutter-xs"
        >
          <button
            id="t-proto"
            type="button"
            role="tab"
            aria-selected={tab === 'proto'}
            onClick={() => setTab('proto')}
            className={
              tab === 'proto'
                ? 'px-gutter-md py-gutter-xs rounded-sm bg-light-primary-container text-light-on-primary-container font-label text-label-sm tabular-nums'
                : 'px-gutter-md py-gutter-xs rounded-sm text-light-on-surface-variant font-label text-label-sm hover:text-light-on-surface tabular-nums'
            }
          >
            {`Protocols (${templates.length})`}
          </button>
          <button
            id="t-meds"
            type="button"
            role="tab"
            aria-selected={tab === 'meds'}
            onClick={() => setTab('meds')}
            className={
              tab === 'meds'
                ? 'px-gutter-md py-gutter-xs rounded-sm bg-light-primary-container text-light-on-primary-container font-label text-label-sm tabular-nums'
                : 'px-gutter-md py-gutter-xs rounded-sm text-light-on-surface-variant font-label text-label-sm hover:text-light-on-surface tabular-nums'
            }
          >
            {`My Top Medicines (${formulary.length})`}
          </button>
        </div>

        {tab === 'proto' ? (
          <button
            type="button"
            onClick={openCreateModal}
            className="min-h-[40px] px-gutter-md rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-clinical-teal-hover inline-flex items-center gap-gutter-xs transition-colors duration-state-change"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            New Protocol
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              setDrugQuery('');
              setDrugModalOpen(true);
            }}
            className="min-h-[40px] px-gutter-md rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-clinical-teal-hover inline-flex items-center gap-gutter-xs transition-colors duration-state-change"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            Add Medicine
          </button>
        )}
      </div>

      {/* Quiet filter strip */}
      <div className="flex flex-wrap items-center gap-gutter-sm">
        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <Search
            className="w-4 h-4 text-light-outline absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tab === 'proto' ? 'Filter protocols…' : 'Filter medicines or salts…'}
            aria-label={tab === 'proto' ? 'Filter protocols' : 'Filter medicines'}
            className="w-full h-9 pl-9 pr-3 rounded border border-light-outline-variant bg-light-surface text-body-sm text-light-on-surface placeholder:text-light-outline focus:outline-none focus:border-light-primary"
          />
        </div>
        {tab === 'proto' && tags.length > 1 && (
          <select
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
            aria-label="Filter by specialty tag"
            className="h-9 px-3 rounded border border-light-outline-variant bg-light-surface text-body-sm text-light-on-surface focus:outline-none focus:border-light-primary"
          >
            <option value="">All specialties</option>
            {tags.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-safety-red/30 bg-safety-red-bg px-gutter-lg py-gutter-md text-body-sm text-on-safety-red-bg"
        >
          {error}
        </div>
      )}

      {/* Protocols Grid (Stitch A5) */}
      {tab === 'proto' && (
        <section id="panel-proto" aria-label="Rx protocol templates">
          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-lg">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="h-36 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-lg animate-pulse"
                />
              ))}
            </div>
          ) : filteredTemplates.length === 0 ? (
            <div className="rounded-lg border border-dashed border-light-outline-variant bg-light-surface p-section text-center flex flex-col items-center gap-gutter-sm">
              <FileText className="w-6 h-6 text-light-outline" aria-hidden="true" />
              <p className="font-title text-title-md text-light-on-surface">
                {templates.length === 0 ? 'No protocols yet' : 'No matching protocols'}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                {templates.length === 0
                  ? 'Save your common Rx bundles for 1-tap apply during consultation.'
                  : 'Try clearing your search or specialty filter.'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-lg">
              {filteredTemplates.map((tpl) => (
                <article
                  key={tpl.id}
                  data-template-card={tpl.id}
                  className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-sm"
                >
                  <div className="flex items-start justify-between gap-gutter-sm">
                    <h2 className="font-title text-title-md text-light-on-surface">{tpl.name}</h2>
                    {tpl.tag && (
                      <span className="shrink-0 px-gutter-xs py-0.5 rounded-sm bg-light-surface-container text-light-on-surface-variant font-label text-label-sm">
                        {tpl.tag}
                      </span>
                    )}
                  </div>
                  <p className="font-body text-body-sm text-light-on-surface-variant line-clamp-3">
                    {formatTemplateSummary(tpl)}
                  </p>
                  <div className="mt-auto pt-gutter-sm flex items-center justify-between gap-gutter-sm">
                    <div className="flex items-center gap-gutter-md">
                      <button
                        type="button"
                        onClick={() => openEditModal(tpl)}
                        className="font-label text-label-sm text-light-primary hover:underline"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={busyId === tpl.id}
                        onClick={() => void handleClone(tpl.id)}
                        className="font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface disabled:opacity-50"
                      >
                        Clone
                      </button>
                      <button
                        type="button"
                        disabled={busyId === tpl.id}
                        onClick={() => void handleDeleteTemplate(tpl.id)}
                        aria-label={`Delete ${tpl.name}`}
                        className="text-light-outline hover:text-safety-red disabled:opacity-50 p-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <span className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
                      {`${tpl.use_count}×`}
                    </span>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {/* My Top Medicines Table (Stitch A5) */}
      {tab === 'meds' && (
        <section
          id="panel-meds"
          aria-label="My top medicines"
          className="bg-light-surface border border-light-outline-variant rounded-lg overflow-hidden"
        >
          {loading ? (
            <div className="p-gutter-lg space-y-gutter-sm">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-12 rounded bg-light-surface-container animate-pulse" />
              ))}
            </div>
          ) : filteredFormulary.length === 0 ? (
            <div className="p-section text-center flex flex-col items-center gap-gutter-sm">
              <Pill className="w-6 h-6 text-light-outline" aria-hidden="true" />
              <p className="font-title text-title-md text-light-on-surface">
                {formulary.length === 0 ? 'No favourites yet' : 'No matching medicines'}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Add frequently prescribed brands from your drug master to prioritize matching.
              </p>
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-light-outline-variant">
                  <th className="py-gutter-md px-gutter-lg font-label text-label-sm text-light-on-surface-variant">
                    Brand &amp; Salt
                  </th>
                  <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant">
                    Form &amp; Strength
                  </th>
                  <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant">
                    Prescribed
                  </th>
                  <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant text-right">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant">
                {filteredFormulary.map((item) => (
                  <tr key={item.id}>
                    <td className="py-gutter-md px-gutter-lg">
                      <div className="font-label text-label-lg text-light-on-surface">
                        {item.brand_name}
                      </div>
                      <div className="font-body text-body-sm text-light-on-surface-variant">
                        {item.generic_salt}
                      </div>
                    </td>
                    <td className="py-gutter-md px-gutter-md font-body text-body-sm text-light-on-surface-variant tabular-nums">
                      {[item.dosage_form, item.strength].filter(Boolean).join(' · ') || '—'}
                    </td>
                    <td className="py-gutter-md px-gutter-md font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
                      {`${item.use_count}×`}
                    </td>
                    <td className="py-gutter-md px-gutter-md text-right">
                      <button
                        type="button"
                        disabled={busyId === item.drug_id}
                        onClick={() => void handleRemoveDrug(item.drug_id)}
                        aria-label={`Remove ${item.brand_name}`}
                        className="inline-flex items-center gap-1 font-label text-label-sm text-light-outline hover:text-safety-red disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {/* Protocol Create / Edit Modal */}
      {editorOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="tpl-modal-title"
          className="fixed inset-0 z-50 bg-obsidian/40 flex items-center justify-center p-gutter-lg"
        >
          <form
            onSubmit={(e) => void handleSaveTemplate(e)}
            className="w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col gap-gutter-md"
          >
            <div className="flex items-center justify-between">
              <h2
                id="tpl-modal-title"
                className="font-headline text-headline-md text-light-on-surface"
              >
                {editingId ? 'Edit Protocol' : 'New Protocol'}
              </h2>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setEditorOpen(false)}
                className="p-1 rounded hover:bg-light-surface-container text-light-on-surface-variant"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            {formError && (
              <div
                role="alert"
                className="rounded border border-safety-red/30 bg-safety-red-bg px-gutter-md py-gutter-sm text-body-sm text-on-safety-red-bg"
              >
                {formError}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md">
              <label className="md:col-span-2 flex flex-col gap-1">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Protocol Name *
                </span>
                <input
                  type="text"
                  required
                  maxLength={120}
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="e.g. Viral Fever"
                  className="h-10 px-3 rounded border border-light-outline-variant bg-light-surface text-body-md focus:outline-none focus:border-light-primary"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Specialty / Tag
                </span>
                <input
                  type="text"
                  maxLength={60}
                  value={formTag}
                  onChange={(e) => setFormTag(e.target.value)}
                  placeholder="General"
                  className="h-10 px-3 rounded border border-light-outline-variant bg-light-surface text-body-md focus:outline-none focus:border-light-primary"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Chief Complaints (comma-separated)
                </span>
                <input
                  type="text"
                  value={formComplaints}
                  onChange={(e) => setFormComplaints(e.target.value)}
                  placeholder="Fever, Body ache"
                  className="h-10 px-3 rounded border border-light-outline-variant bg-light-surface text-body-sm focus:outline-none focus:border-light-primary"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Diagnosis (comma-separated)
                </span>
                <input
                  type="text"
                  value={formDiagnosis}
                  onChange={(e) => setFormDiagnosis(e.target.value)}
                  placeholder="Viral Fever"
                  className="h-10 px-3 rounded border border-light-outline-variant bg-light-surface text-body-sm focus:outline-none focus:border-light-primary"
                />
              </label>
            </div>

            <label className="flex flex-col gap-1">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                Advice (comma-separated)
              </span>
              <input
                type="text"
                value={formAdvice}
                onChange={(e) => setFormAdvice(e.target.value)}
                placeholder="Steam & Hydration, Rest"
                className="h-10 px-3 rounded border border-light-outline-variant bg-light-surface text-body-sm focus:outline-none focus:border-light-primary"
              />
            </label>

            <div className="flex flex-col gap-gutter-sm">
              <div className="flex items-center justify-between">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Medications (blank doses stay unset until resolved in consult)
                </span>
                <button
                  type="button"
                  onClick={() => setFormMeds((prev) => [...prev, { ...EMPTY_MED_ROW }])}
                  className="font-label text-label-sm text-light-primary hover:underline inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  Add Row
                </button>
              </div>
              {formMeds.map((row, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-1 md:grid-cols-12 gap-gutter-xs rounded border border-light-outline-variant p-gutter-sm bg-light-surface-container-low"
                >
                  <input
                    type="text"
                    value={row.brand}
                    onChange={(e) =>
                      setFormMeds((prev) =>
                        prev.map((m, i) => (i === idx ? { ...m, brand: e.target.value } : m)),
                      )
                    }
                    placeholder="Brand"
                    aria-label={`Medication ${idx + 1} brand`}
                    className="md:col-span-3 h-9 px-2 rounded border border-light-outline-variant bg-light-surface text-body-sm"
                  />
                  <input
                    type="text"
                    value={row.generic_salt}
                    onChange={(e) =>
                      setFormMeds((prev) =>
                        prev.map((m, i) =>
                          i === idx ? { ...m, generic_salt: e.target.value } : m,
                        ),
                      )
                    }
                    placeholder="Salt (optional)"
                    aria-label={`Medication ${idx + 1} salt`}
                    className="md:col-span-3 h-9 px-2 rounded border border-light-outline-variant bg-light-surface text-body-sm"
                  />
                  <input
                    type="text"
                    value={row.dose}
                    onChange={(e) =>
                      setFormMeds((prev) =>
                        prev.map((m, i) => (i === idx ? { ...m, dose: e.target.value } : m)),
                      )
                    }
                    placeholder="Dose"
                    aria-label={`Medication ${idx + 1} dose`}
                    className="md:col-span-2 h-9 px-2 rounded border border-light-outline-variant bg-light-surface text-body-sm"
                  />
                  <input
                    type="text"
                    value={row.frequency}
                    onChange={(e) =>
                      setFormMeds((prev) =>
                        prev.map((m, i) => (i === idx ? { ...m, frequency: e.target.value } : m)),
                      )
                    }
                    placeholder="1-0-1 / OD"
                    aria-label={`Medication ${idx + 1} frequency`}
                    className="md:col-span-2 h-9 px-2 rounded border border-light-outline-variant bg-light-surface text-body-sm font-mono"
                  />
                  <div className="md:col-span-2 flex items-center gap-1">
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={row.duration_value}
                      onChange={(e) =>
                        setFormMeds((prev) =>
                          prev.map((m, i) =>
                            i === idx ? { ...m, duration_value: e.target.value } : m,
                          ),
                        )
                      }
                      placeholder="Days"
                      aria-label={`Medication ${idx + 1} duration`}
                      className="w-full h-9 px-2 rounded border border-light-outline-variant bg-light-surface text-body-sm tabular-nums"
                    />
                    {formMeds.length > 1 && (
                      <button
                        type="button"
                        aria-label={`Remove medication ${idx + 1}`}
                        onClick={() => setFormMeds((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-1 text-light-outline hover:text-safety-red shrink-0"
                      >
                        <X className="w-4 h-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    value={row.instructions}
                    onChange={(e) =>
                      setFormMeds((prev) =>
                        prev.map((m, i) =>
                          i === idx ? { ...m, instructions: e.target.value } : m,
                        ),
                      )
                    }
                    placeholder="Instructions (e.g. After food)"
                    aria-label={`Medication ${idx + 1} instructions`}
                    className="md:col-span-12 h-9 px-2 rounded border border-light-outline-variant bg-light-surface text-body-sm"
                  />
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md">
              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Follow-up (days)
                </span>
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={formFollowUpDays}
                  onChange={(e) => setFormFollowUpDays(e.target.value)}
                  placeholder="Optional"
                  className="h-10 px-3 rounded border border-light-outline-variant bg-light-surface text-body-sm tabular-nums"
                />
              </label>
              <label className="md:col-span-2 flex flex-col gap-1">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Follow-up Condition
                </span>
                <input
                  type="text"
                  maxLength={160}
                  value={formFollowUpCondition}
                  onChange={(e) => setFormFollowUpCondition(e.target.value)}
                  placeholder="e.g. If fever persists"
                  className="h-10 px-3 rounded border border-light-outline-variant bg-light-surface text-body-sm"
                />
              </label>
            </div>

            <div className="flex items-center justify-end gap-gutter-sm pt-gutter-sm border-t border-light-outline-variant">
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="min-h-[40px] px-gutter-md rounded border border-light-outline-variant font-label text-label-sm text-light-on-surface-variant hover:bg-light-surface-container"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="min-h-[40px] px-gutter-lg rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-clinical-teal-hover disabled:opacity-50"
              >
                {saving ? 'Saving…' : editingId ? 'Save Changes' : 'Create Protocol'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add Medicine Modal */}
      {drugModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="drug-modal-title"
          className="fixed inset-0 z-50 bg-obsidian/40 flex items-center justify-center p-gutter-lg"
        >
          <div className="w-full max-w-lg max-h-[85vh] overflow-hidden bg-light-surface border border-light-outline-variant rounded-xl flex flex-col">
            <div className="p-gutter-lg border-b border-light-outline-variant flex items-center justify-between">
              <h2
                id="drug-modal-title"
                className="font-headline text-headline-md text-light-on-surface"
              >
                Add to My Top Medicines
              </h2>
              <button
                type="button"
                aria-label="Close drug picker"
                onClick={() => setDrugModalOpen(false)}
                className="p-1 rounded hover:bg-light-surface-container text-light-on-surface-variant"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            <div className="p-gutter-lg border-b border-light-outline-variant">
              <input
                type="search"
                value={drugQuery}
                onChange={(e) => setDrugQuery(e.target.value)}
                placeholder="Search brand or generic salt…"
                aria-label="Search drug master"
                className="w-full h-10 px-3 rounded border border-light-outline-variant bg-light-surface text-body-sm focus:outline-none focus:border-light-primary"
              />
            </div>
            <div className="overflow-y-auto divide-y divide-light-outline-variant max-h-80">
              {searchingDrugs ? (
                <p className="p-gutter-lg text-body-sm text-light-on-surface-variant">Searching…</p>
              ) : drugResults.length === 0 ? (
                <p className="p-gutter-lg text-body-sm text-light-on-surface-variant">
                  No matching medicines found.
                </p>
              ) : (
                drugResults.map((drug) => {
                  const alreadyAdded = formularyDrugIds.has(drug.id);
                  return (
                    <div
                      key={drug.id}
                      className="p-gutter-md px-gutter-lg flex items-center justify-between gap-gutter-md"
                    >
                      <div className="min-w-0">
                        <div className="font-label text-label-lg text-light-on-surface truncate">
                          {drug.brand_name}
                        </div>
                        <div className="font-body text-body-sm text-light-on-surface-variant truncate">
                          {drug.generic_salt}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={alreadyAdded || busyId === drug.id}
                        onClick={() => void handleAddDrug(drug.id)}
                        className={
                          alreadyAdded
                            ? 'shrink-0 px-gutter-md py-1.5 rounded bg-light-surface-container text-light-on-surface-variant font-label text-label-sm'
                            : 'shrink-0 px-gutter-md py-1.5 rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-clinical-teal-hover disabled:opacity-50'
                        }
                      >
                        {alreadyAdded ? 'Added' : 'Add'}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default TemplatesFormularyPage;
