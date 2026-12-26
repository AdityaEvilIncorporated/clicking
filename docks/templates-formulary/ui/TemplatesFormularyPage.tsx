import {
  Dialog,
  Field,
  FilledButton,
  MessageLine,
  OfflineMessage,
  SelectField,
  SkeletonRows,
  Table,
  Tabs,
  WordAction,
} from '@clinic-os/ui';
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
import { UploadMedicinesDialog } from './UploadMedicinesDialog';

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

function useOffline(): boolean {
  const [offline, setOffline] = useState(
    () => typeof navigator !== 'undefined' && navigator.onLine === false,
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return offline;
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
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [drugQuery, setDrugQuery] = useState('');
  const [drugResults, setDrugResults] = useState<DrugSearchResult[]>([]);
  const [searchingDrugs, setSearchingDrugs] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const offline = useOffline();

  const loadAll = useCallback(async () => {
    setError(null);
    setLoadFailed(false);
    setLoading(true);
    try {
      const [tplRes, formRes] = await Promise.all([
        listTemplates({}, fetcher),
        listFormulary('', fetcher),
      ]);
      setTemplates(tplRes.templates);
      setFormulary(formRes.items);
    } catch {
      setLoadFailed(true);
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
      setFormError('Template name is required.');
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
      setFormError('Could not save the template. Check frequency format (e.g. 1-0-1, OD, SOS).');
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
      setError('Could not copy the template.');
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
      setError('Could not delete the template.');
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

  const setMed = (idx: number, patch: Partial<DraftMedRow>) =>
    setFormMeds((prev) => prev.map((m, i) => (i === idx ? { ...m, ...patch } : m)));

  const templatesList = loading ? (
    <SkeletonRows rows={4} label="Loading templates" />
  ) : filteredTemplates.length === 0 ? (
    loadFailed ? null : (
      <p className="py-3">
        <strong className="block font-semibold">
          {templates.length === 0 ? 'No templates yet' : 'No matching templates'}
        </strong>
        <span className="text-soma-muted">
          {templates.length === 0
            ? 'Save your common prescriptions to use them during a consultation.'
            : 'Try clearing your search or specialty filter.'}
        </span>
      </p>
    )
  ) : (
    <Table<TemplateRecord>
      caption="Prescription templates"
      minWidth={480}
      rows={filteredTemplates}
      rowKey={(tpl) => tpl.id}
      columns={[
        {
          id: 'name',
          header: 'Name',
          cell: (tpl) => (
            <div data-template-card={tpl.id}>
              <strong className="block text-soma-lg font-semibold">{tpl.name}</strong>
              {tpl.tag && <span className="block text-soma-sm text-soma-muted">{tpl.tag}</span>}
            </div>
          ),
        },
        { id: 'summary', header: 'Medicines and advice', cell: formatTemplateSummary },
        { id: 'used', header: 'Used', numeric: true, cell: (tpl) => `${tpl.use_count}×` },
        {
          id: 'actions',
          header: 'Actions',
          numeric: true,
          cell: (tpl) => (
            <div className="flex flex-wrap items-center justify-end gap-x-4">
              <WordAction aria-label={`Edit ${tpl.name}`} onClick={() => openEditModal(tpl)}>
                Edit
              </WordAction>
              <WordAction
                aria-label={`Copy ${tpl.name}`}
                disabled={busyId === tpl.id}
                onClick={() => void handleClone(tpl.id)}
              >
                Copy
              </WordAction>
              <WordAction
                aria-label={`More for ${tpl.name}`}
                aria-expanded={openId === tpl.id}
                onClick={() => setOpenId((current) => (current === tpl.id ? null : tpl.id))}
              >
                More
              </WordAction>
              {openId === tpl.id && (
                <WordAction
                  aria-label={`Delete ${tpl.name}`}
                  disabled={busyId === tpl.id}
                  onClick={() => void handleDeleteTemplate(tpl.id)}
                >
                  Delete
                </WordAction>
              )}
            </div>
          ),
        },
      ]}
    />
  );

  const medicinesList = loading ? (
    <SkeletonRows rows={4} label="Loading medicines" />
  ) : filteredFormulary.length === 0 ? (
    loadFailed ? null : (
      <p className="py-3">
        <strong className="block font-semibold">
          {formulary.length === 0 ? 'No favourites yet' : 'No matching medicines'}
        </strong>
        <span className="text-soma-muted">
          Add the brands you prescribe often, so they are matched first.
        </span>
      </p>
    )
  ) : (
    <Table<FormularyItem>
      caption="My medicines"
      minWidth={440}
      rows={filteredFormulary}
      rowKey={(item) => item.id}
      columns={[
        {
          id: 'brand',
          header: 'Brand and salt',
          cell: (item) => (
            <>
              <strong className="block text-soma-lg font-semibold">{item.brand_name}</strong>
              <span className="block text-soma-sm text-soma-muted">{item.generic_salt}</span>
            </>
          ),
        },
        {
          id: 'form',
          header: 'Form and strength',
          cell: (item) => [item.dosage_form, item.strength].filter(Boolean).join(', ') || '—',
        },
        { id: 'used', header: 'Prescribed', numeric: true, cell: (item) => `${item.use_count}×` },
        {
          id: 'actions',
          header: 'Actions',
          numeric: true,
          cell: (item) => (
            <WordAction
              disabled={busyId === item.drug_id}
              aria-label={`Remove ${item.brand_name}`}
              onClick={() => void handleRemoveDrug(item.drug_id)}
            >
              Remove
            </WordAction>
          ),
        },
      ]}
    />
  );

  return (
    <div
      data-dock-page="templates-formulary"
      className="flex w-full flex-1 flex-col gap-4 bg-white p-3 font-soma text-soma-md text-soma-ink sm:p-5"
    >
      <OfflineMessage offline={offline} />

      <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <h1 className="mr-auto font-soma-head text-soma-title">Templates</h1>
        <Field
          type="search"
          label={tab === 'proto' ? 'Filter templates' : 'Filter medicines'}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {tab === 'proto' && tags.length > 1 && (
          <SelectField
            label="Specialty"
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
          >
            <option value="">All specialties</option>
            {tags.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </SelectField>
        )}
        {tab === 'proto' ? (
          <FilledButton onClick={openCreateModal}>New template</FilledButton>
        ) : (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <WordAction onClick={() => setUploadModalOpen(true)}>Upload list</WordAction>
            <FilledButton
              onClick={() => {
                setDrugQuery('');
                setDrugModalOpen(true);
              }}
            >
              Add Medicine
            </FilledButton>
          </div>
        )}
      </div>

      {loadFailed && !loading && (
        <MessageLine tone="danger" lead="Could not load templates and medicines.">
          <WordAction onClick={() => void loadAll()}>Try again</WordAction>
        </MessageLine>
      )}
      {error && <MessageLine tone="danger" lead={error} />}

      <Tabs<ActiveTab>
        label="Templates and formulary views"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'proto', label: `Templates (${templates.length})`, content: templatesList },
          { id: 'meds', label: `My medicines (${formulary.length})`, content: medicinesList },
        ]}
      />

      <Dialog
        open={editorOpen}
        title={editingId ? 'Edit template' : 'New template'}
        onClose={() => setEditorOpen(false)}
        className="!w-[min(42rem,calc(100vw-2rem))]"
        actions={
          <>
            <WordAction onClick={() => setEditorOpen(false)}>Cancel</WordAction>
            <FilledButton type="submit" form="tpl-form" busy={saving} busyLabel="Saving">
              {editingId ? 'Save changes' : 'Create template'}
            </FilledButton>
          </>
        }
      >
        <form
          id="tpl-form"
          onSubmit={(e) => void handleSaveTemplate(e)}
          className="flex flex-col gap-4"
        >
          {formError && <MessageLine tone="danger" lead={formError} />}
          <div className="flex flex-wrap gap-4">
            <Field
              label="Template name (required)"
              required
              maxLength={120}
              value={formName}
              onChange={(e) => setFormName(e.target.value)}
              className="flex-[2_1_14rem]"
            />
            <Field
              label="Specialty or tag"
              maxLength={60}
              value={formTag}
              onChange={(e) => setFormTag(e.target.value)}
              className="flex-[1_1_8rem]"
            />
          </div>
          <div className="flex flex-wrap gap-4">
            <Field
              label="Chief complaints (comma-separated)"
              value={formComplaints}
              onChange={(e) => setFormComplaints(e.target.value)}
              className="flex-[1_1_14rem]"
            />
            <Field
              label="Diagnosis (comma-separated)"
              value={formDiagnosis}
              onChange={(e) => setFormDiagnosis(e.target.value)}
              className="flex-[1_1_14rem]"
            />
          </div>
          <Field
            label="Advice (comma-separated)"
            value={formAdvice}
            onChange={(e) => setFormAdvice(e.target.value)}
          />

          <div>
            <div className="flex flex-wrap items-center justify-between gap-x-4">
              <span className="text-soma-sm text-soma-muted">
                Medications (blank doses stay unset until resolved in consult)
              </span>
              <WordAction onClick={() => setFormMeds((prev) => [...prev, { ...EMPTY_MED_ROW }])}>
                Add Row
              </WordAction>
            </div>
            <div className="flex flex-col gap-2">
              {formMeds.map((row, idx) => (
                <div key={idx} className="flex flex-wrap items-end gap-3 bg-soma-wash p-3">
                  <Field
                    label="Brand"
                    aria-label={`Medication ${idx + 1} brand`}
                    value={row.brand}
                    onChange={(e) => setMed(idx, { brand: e.target.value })}
                    className="flex-[1_1_8rem]"
                  />
                  <Field
                    label="Salt (optional)"
                    aria-label={`Medication ${idx + 1} salt`}
                    value={row.generic_salt}
                    onChange={(e) => setMed(idx, { generic_salt: e.target.value })}
                    className="flex-[1_1_8rem]"
                  />
                  <Field
                    label="Dose"
                    aria-label={`Medication ${idx + 1} dose`}
                    value={row.dose}
                    onChange={(e) => setMed(idx, { dose: e.target.value })}
                    className="flex-[1_1_6rem]"
                  />
                  <Field
                    label="Frequency (1-0-1, OD)"
                    aria-label={`Medication ${idx + 1} frequency`}
                    value={row.frequency}
                    onChange={(e) => setMed(idx, { frequency: e.target.value })}
                    className="flex-[1_1_8rem]"
                  />
                  <Field
                    label={`Duration (${row.duration_unit})`}
                    aria-label={`Medication ${idx + 1} duration`}
                    value={row.duration_value}
                    onChange={(e) => setMed(idx, { duration_value: e.target.value })}
                    type="number"
                    min={1}
                    max={365}
                    className="flex-[1_1_6rem]"
                  />
                  <Field
                    label="Instructions (After food)"
                    aria-label={`Medication ${idx + 1} instructions`}
                    value={row.instructions}
                    onChange={(e) => setMed(idx, { instructions: e.target.value })}
                    className="flex-[3_1_14rem]"
                  />
                  {formMeds.length > 1 && (
                    <WordAction
                      aria-label={`Remove medication ${idx + 1}`}
                      onClick={() => setFormMeds((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      Remove
                    </WordAction>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap gap-4">
            <Field
              label="Follow-up (days)"
              type="number"
              min={1}
              max={365}
              value={formFollowUpDays}
              onChange={(e) => setFormFollowUpDays(e.target.value)}
              className="flex-[1_1_8rem]"
            />
            <Field
              label="Follow-up condition"
              maxLength={160}
              value={formFollowUpCondition}
              onChange={(e) => setFormFollowUpCondition(e.target.value)}
              className="flex-[2_1_14rem]"
            />
          </div>
        </form>
      </Dialog>

      <Dialog
        open={drugModalOpen}
        title="Add to My medicines"
        onClose={() => setDrugModalOpen(false)}
        actions={<WordAction onClick={() => setDrugModalOpen(false)}>Close</WordAction>}
      >
        <Field
          type="search"
          label="Search brand or generic salt"
          value={drugQuery}
          onChange={(e) => setDrugQuery(e.target.value)}
        />
        <div className="mt-2 max-h-80 overflow-y-auto">
          {searchingDrugs ? (
            <SkeletonRows rows={3} label="Searching" />
          ) : drugResults.length === 0 ? (
            <p className="py-3 text-soma-muted">No matching medicines found.</p>
          ) : (
            <ul>
              {drugResults.map((drug) => {
                const alreadyAdded = formularyDrugIds.has(drug.id);
                return (
                  <li
                    key={drug.id}
                    className="flex items-center justify-between gap-4 border-b border-soma-row py-2"
                  >
                    <div className="min-w-0">
                      <strong className="block font-semibold">{drug.brand_name}</strong>
                      <span className="block text-soma-sm text-soma-muted">
                        {drug.generic_salt}
                      </span>
                    </div>
                    <WordAction
                      disabled={alreadyAdded || busyId === drug.id}
                      aria-label={`${alreadyAdded ? 'Added' : 'Add'} ${drug.brand_name}`}
                      onClick={() => void handleAddDrug(drug.id)}
                    >
                      {alreadyAdded ? 'Added' : 'Add'}
                    </WordAction>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Dialog>

      <UploadMedicinesDialog
        open={uploadModalOpen}
        onClose={() => setUploadModalOpen(false)}
        onSaved={() => void loadAll()}
        {...(fetcher ? { fetcher } : {})}
      />
    </div>
  );
}

export default TemplatesFormularyPage;
