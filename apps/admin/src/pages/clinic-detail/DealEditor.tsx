// A clinic's own deal: price, features and limits. Every save is a new version (T-094).
import { isUnbuiltFeature } from '@clinic-os/schemas';
import { Field, FilledButton, SelectField, SkeletonRows, Table, WordAction } from '@clinic-os/ui';
import { useEffect, useState } from 'react';
import { Check, Heading, Problem, TextArea } from '../../components/bits';
import {
  formatInrPaise,
  listClinicDeals,
  saveClinicDeal,
  type AdminClinicDetail,
  type AdminDealsResponse,
  type AdminDealVersion,
} from '../../lib/admin-api';
import {
  applyTemplate,
  dealPriceText,
  formFromDeal,
  PERIOD_WORDS,
  toDealInput,
  type DealForm,
  type FeatureForm,
} from './deal-form';

const STATE_WORDS: Record<AdminDealVersion['state'], string> = {
  current: 'In use',
  planned: 'Planned',
  past: 'Old',
  replaced: 'Replaced before it started',
};

const day = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' });

export interface DealEditorProps {
  detail: AdminClinicDetail;
  /** For tests: skips loading. */
  initialDeals?: AdminDealsResponse;
  onSaved: (message: string) => Promise<void>;
}

export function DealEditor({ detail, initialDeals, onSaved }: DealEditorProps) {
  const clinicId = detail.clinic.id;
  const start = (d: AdminDealsResponse) =>
    formFromDeal(d.versions.find((v) => v.state === 'current') ?? d.versions[0], d.features);
  const [deals, setDeals] = useState<AdminDealsResponse | null>(initialDeals ?? null);
  const [form, setForm] = useState<DealForm | null>(initialDeals ? start(initialDeals) : null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const res = await listClinicDeals(clinicId);
      setDeals(res);
      setForm(start(res));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Unable to load the deal');
    }
  }

  useEffect(() => {
    if (!initialDeals) void load();
  }, [clinicId, initialDeals]);

  if (!deals || !form) {
    return problem ? (
      <Problem text={problem} onRetry={() => void load()} />
    ) : (
      <SkeletonRows label="Loading the deal" rows={5} />
    );
  }

  const set = (change: Partial<DealForm>) => setForm({ ...form, ...change });
  const setFeature = (id: string, change: Partial<FeatureForm>) => {
    const feature = form.features[id];
    if (feature) set({ features: { ...form.features, [id]: { ...feature, ...change } } });
  };
  const planned = deals.versions.filter((v) => v.state === 'planned');
  const separately = new Map(
    detail.docks
      .filter((d) => d.source === 'override' || d.source === 'trial')
      .map((d) => [d.id, d]),
  );

  async function save() {
    if (!form || !deals) return;
    const result = toDealInput(form, deals.versions[0]?.version ?? 0);
    if ('problem' in result) {
      setProblem(result.problem);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await saveClinicDeal(clinicId, result.input);
      await load();
      await onSaved(result.input.effective_on ? 'Deal saved for later' : 'Deal saved');
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Unable to save the deal');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section aria-label="Deal" className="flex flex-col gap-5 bg-soma-wash p-4 tabular-nums">
        <div className="grid gap-4 md:grid-cols-3">
          <SelectField
            label="Start from a template"
            value=""
            onChange={(e) => {
              const template = deals.templates.find((t) => t.id === e.target.value);
              if (template) setForm(applyTemplate(form, template, deals.features));
            }}
          >
            <option value="">Copy a template into this deal</option>
            {deals.templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({formatInrPaise(t.monthly_price_paise)} a month)
              </option>
            ))}
          </SelectField>
          <Field
            label="Deal name (the clinic sees it)"
            maxLength={80}
            value={form.name}
            onChange={(e) => set({ name: e.target.value })}
          />
          <SelectField
            label="Billed"
            value={form.billingPeriod}
            onChange={(e) => set({ billingPeriod: e.target.value as DealForm['billingPeriod'] })}
          >
            <option value="monthly">Every month</option>
            <option value="quarterly">Every quarter</option>
            <option value="yearly">Every year</option>
          </SelectField>
          <Field
            label={`Agreed amount ${PERIOD_WORDS[form.billingPeriod]}, ₹`}
            inputMode="decimal"
            value={form.amount}
            onChange={(e) => set({ amount: e.target.value })}
          />
          <div>
            <SelectField
              label="GST"
              value={form.gst}
              onChange={(e) => set({ gst: e.target.value as DealForm['gst'] })}
            >
              <option value="none">No GST</option>
              <option value="extra">Extra</option>
              <option value="included">Included</option>
            </SelectField>
            <span className="text-soma-sm text-soma-muted">
              Choose GST only once AnAtom has a GSTIN.
            </span>
          </div>
          <Field
            label="Setup fee, once, ₹"
            inputMode="decimal"
            value={form.setupFee}
            onChange={(e) => set({ setupFee: e.target.value })}
          />
          <Field
            label={`Discount ${PERIOD_WORDS[form.billingPeriod]}, ₹`}
            inputMode="decimal"
            value={form.discount}
            onChange={(e) => set({ discount: e.target.value })}
          />
          {(
            [
              ['discountEndsOn', 'Last day of the discount'],
              ['trialEndsOn', 'Trial ends'],
              ['startsOn', 'Deal starts'],
              ['renewsOn', 'Renews on'],
            ] as const
          ).map(([key, label]) => (
            <Field
              key={key}
              label={label}
              type="date"
              value={form[key]}
              onChange={(e) => set({ [key]: e.target.value })}
            />
          ))}
        </div>

        <div>
          <Heading>Features</Heading>
          {deals.features.map((f) => {
            const value = form.features[f.id];
            if (!value) return null;
            const override = separately.get(f.id);
            return (
              <div
                key={f.id}
                className="grid items-end gap-x-4 border-b border-soma-field/40 py-1 md:grid-cols-3"
              >
                <div>
                  <Check
                    label={isUnbuiltFeature(f.id) ? `${f.name} (not built yet)` : f.name}
                    // One that an earlier deal has can be taken out, never added.
                    disabled={isUnbuiltFeature(f.id) && !value.on}
                    checked={value.on}
                    onChange={(on) => setFeature(f.id, { on })}
                  />
                  {override && (
                    <span className="block text-soma-sm text-soma-muted">
                      {override.source === 'trial'
                        ? 'On trial now, whatever the deal says.'
                        : `Switched ${override.enabled ? 'on' : 'off'} on the Features tab, whatever the deal says.`}
                    </span>
                  )}
                </div>
                {value.on && (
                  <Field
                    label={`Add-on price for ${f.name}`}
                    placeholder="Included"
                    inputMode="decimal"
                    value={value.addon}
                    onChange={(e) => setFeature(f.id, { addon: e.target.value })}
                  />
                )}
                {value.on && (
                  <div className="flex flex-col gap-2">
                    {Object.entries(value.limits).map(([key, limit]) => {
                      const label = f.meters.find((m) => m.key === key)?.label ?? key;
                      return (
                        <Field
                          key={key}
                          label={`${f.name}: ${label}`}
                          placeholder="No limit"
                          inputMode="numeric"
                          value={limit}
                          onChange={(e) =>
                            setFeature(f.id, { limits: { ...value.limits, [key]: e.target.value } })
                          }
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <p className="text-soma-muted">
          Allergy, duplicate, schedule and dose checks, the voice accuracy gate, audio deletion and
          doctor approval are always on. No deal can change them.
        </p>

        <TextArea
          label="Private notes (only Super Admins see them; never write about a patient)"
          maxLength={4000}
          value={form.notes}
          onChange={(e) => set({ notes: e.target.value })}
        />

        <div className="flex flex-wrap items-end justify-between gap-4">
          <Field
            label="This change starts on (empty = now)"
            type="date"
            value={form.effectiveOn}
            onChange={(e) => set({ effectiveOn: e.target.value })}
          />
          <FilledButton busy={busy} busyLabel="Saving" onClick={() => void save()}>
            Save Deal
          </FilledButton>
        </div>
        {planned.length > 0 && (
          <p className="text-soma-muted">
            A change is planned for{' '}
            {planned.map((v) => day.format(new Date(v.effective_from))).join(' and ')}. Saving
            replaces every planned change that starts on the same day or later.
          </p>
        )}
        <Problem text={problem} />
      </section>

      <section aria-label="Versions" className="flex flex-col gap-2">
        <Heading>Versions</Heading>
        <Table
          caption="Versions"
          rows={deals.versions}
          rowKey={(v) => v.id}
          columns={[
            {
              id: 'when',
              header: 'Version',
              cell: (v) =>
                `${STATE_WORDS[v.state]}, from ${day.format(new Date(v.effective_from))}`,
            },
            {
              id: 'what',
              header: 'Deal',
              cell: (v) =>
                `${v.name}, ${dealPriceText(v)}, features: ${Object.keys(v.features).length}`,
            },
            {
              id: 'open',
              header: 'Action',
              cell: (v) => (
                <WordAction onClick={() => setForm(formFromDeal(v, deals.features))}>
                  Open in the form
                </WordAction>
              ),
            },
          ]}
        />
      </section>
    </>
  );
}
