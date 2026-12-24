// A clinic's own deal: price, features and limits. Every save is a new version (T-094).
import { TableSkeleton } from '@clinic-os/ui';
import { useEffect, useState, type ReactNode } from 'react';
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

const INPUT =
  'min-h-[44px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-md w-full';
const CARD =
  'bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col gap-gutter-lg tabular-nums shadow-card';
const STATE_WORDS: Record<AdminDealVersion['state'], string> = {
  current: 'In use',
  planned: 'Planned',
  past: 'Old',
  replaced: 'Replaced before it started',
};

const day = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' });

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-gutter-xs">
      <span className="font-label text-label-sm text-light-on-surface-variant">{label}</span>
      {children}
    </label>
  );
}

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
    return problem ? <Problem text={problem} /> : <TableSkeleton rows={5} />;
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
      <section aria-label="Deal" className={CARD}>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-lg">
          <Field label="Start from a template">
            <select
              className={INPUT}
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
            </select>
          </Field>
          <Field label="Deal name (the clinic sees it)">
            <input
              className={INPUT}
              maxLength={80}
              value={form.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </Field>
          <Field label="Billed">
            <select
              className={INPUT}
              value={form.billingPeriod}
              onChange={(e) => set({ billingPeriod: e.target.value as DealForm['billingPeriod'] })}
            >
              <option value="monthly">Every month</option>
              <option value="quarterly">Every quarter</option>
              <option value="yearly">Every year</option>
            </select>
          </Field>
          <Field label={`Agreed amount ${PERIOD_WORDS[form.billingPeriod]}, ₹`}>
            <input
              className={INPUT}
              inputMode="decimal"
              value={form.amount}
              onChange={(e) => set({ amount: e.target.value })}
            />
          </Field>
          <Field label="GST">
            <select
              className={INPUT}
              value={form.gst}
              onChange={(e) => set({ gst: e.target.value as DealForm['gst'] })}
            >
              <option value="none">No GST</option>
              <option value="extra">Extra</option>
              <option value="included">Included</option>
            </select>
            <span className="font-body text-body-sm text-light-on-surface-variant">
              Choose GST only once AnAtom has a GSTIN.
            </span>
          </Field>
          <Field label="Setup fee, once, ₹">
            <input
              className={INPUT}
              inputMode="decimal"
              value={form.setupFee}
              onChange={(e) => set({ setupFee: e.target.value })}
            />
          </Field>
          <Field label={`Discount ${PERIOD_WORDS[form.billingPeriod]}, ₹`}>
            <input
              className={INPUT}
              inputMode="decimal"
              value={form.discount}
              onChange={(e) => set({ discount: e.target.value })}
            />
          </Field>
          {(
            [
              ['discountEndsOn', 'Last day of the discount'],
              ['trialEndsOn', 'Trial ends'],
              ['startsOn', 'Deal starts'],
              ['renewsOn', 'Renews on'],
            ] as const
          ).map(([key, label]) => (
            <Field key={key} label={label}>
              <input
                type="date"
                className={INPUT}
                value={form[key]}
                onChange={(e) => set({ [key]: e.target.value })}
              />
            </Field>
          ))}
        </div>

        <table className="w-full text-left font-body text-body-md">
          <caption className="text-left font-title text-title-md text-light-on-surface pb-gutter-sm">
            Features
          </caption>
          <thead className="font-label text-label-sm text-light-on-surface-variant">
            <tr>
              <th className="py-gutter-xs font-normal">Feature</th>
              <th className="py-gutter-xs font-normal">
                Add-on price {PERIOD_WORDS[form.billingPeriod]}, ₹
              </th>
              <th className="py-gutter-xs font-normal">Limit a month</th>
            </tr>
          </thead>
          <tbody>
            {deals.features.map((f) => {
              const value = form.features[f.id];
              if (!value) return null;
              const override = separately.get(f.id);
              return (
                <tr key={f.id} className="border-t border-light-outline-variant align-top">
                  <td className="py-gutter-sm pr-gutter-md">
                    <label className="inline-flex items-center gap-gutter-sm min-h-[44px]">
                      <input
                        type="checkbox"
                        className="w-5 h-5"
                        checked={value.on}
                        onChange={(e) => setFeature(f.id, { on: e.target.checked })}
                      />
                      {f.name}
                    </label>
                    {override && (
                      <span className="block text-body-sm text-light-on-surface-variant">
                        {override.source === 'trial'
                          ? 'On trial now, whatever the deal says.'
                          : `Switched ${override.enabled ? 'on' : 'off'} on the Dock Switchboard, whatever the deal says.`}
                      </span>
                    )}
                  </td>
                  <td className="py-gutter-sm pr-gutter-md">
                    {value.on && (
                      <input
                        aria-label={`Add-on price for ${f.name}`}
                        placeholder="Included"
                        className={INPUT}
                        inputMode="decimal"
                        value={value.addon}
                        onChange={(e) => setFeature(f.id, { addon: e.target.value })}
                      />
                    )}
                  </td>
                  <td className="py-gutter-sm">
                    {value.on &&
                      Object.entries(value.limits).map(([key, limit]) => {
                        const label = f.meters.find((m) => m.key === key)?.label ?? key;
                        return (
                          <Field key={key} label={label}>
                            <input
                              aria-label={`${f.name}: ${label}`}
                              placeholder="No limit"
                              className={INPUT}
                              inputMode="numeric"
                              value={limit}
                              onChange={(e) =>
                                setFeature(f.id, {
                                  limits: { ...value.limits, [key]: e.target.value },
                                })
                              }
                            />
                          </Field>
                        );
                      })}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="font-body text-body-sm text-light-on-surface-variant">
          Allergy, duplicate, schedule and dose checks, the voice accuracy gate, audio deletion and
          doctor approval are always on. No deal can change them.
        </p>

        <Field label="Private notes (only Super Admins see them; never write about a patient)">
          <textarea
            className={`${INPUT} min-h-[88px] py-gutter-sm`}
            maxLength={4000}
            value={form.notes}
            onChange={(e) => set({ notes: e.target.value })}
          />
        </Field>

        <div className="flex flex-wrap items-end justify-between gap-gutter-md">
          <Field label="This change starts on (empty = now)">
            <input
              type="date"
              className={INPUT}
              value={form.effectiveOn}
              onChange={(e) => set({ effectiveOn: e.target.value })}
            />
          </Field>
          <button
            type="button"
            disabled={busy}
            onClick={() => void save()}
            className="min-h-[44px] px-gutter-lg rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm disabled:opacity-60"
          >
            Save Deal
          </button>
        </div>
        {planned.length > 0 && (
          <p className="font-body text-body-sm text-light-on-surface-variant">
            A change is planned for{' '}
            {planned.map((v) => day.format(new Date(v.effective_from))).join(' and ')}. Saving
            replaces every planned change that starts on the same day or later.
          </p>
        )}
        {problem && <Problem text={problem} />}
      </section>

      <section aria-label="Versions" className={CARD}>
        <table className="w-full text-left font-body text-body-md">
          <caption className="text-left font-title text-title-md text-light-on-surface pb-gutter-sm">
            Versions
          </caption>
          <tbody>
            {deals.versions.map((v) => (
              <tr key={v.id} className="border-t border-light-outline-variant">
                <td className="py-gutter-sm pr-gutter-md">
                  {STATE_WORDS[v.state]}, from {day.format(new Date(v.effective_from))}
                </td>
                <td className="py-gutter-sm pr-gutter-md">
                  {v.name}, {dealPriceText(v)}, features: {Object.keys(v.features).length}
                </td>
                <td className="py-gutter-sm text-right">
                  <button
                    type="button"
                    onClick={() => setForm(formFromDeal(v, deals.features))}
                    className="min-h-[44px] font-label text-label-sm text-clinical-teal"
                  >
                    Open in the form
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}

function Problem({ text }: { text: string }) {
  return (
    <p
      role="alert"
      className="px-gutter-md py-gutter-sm rounded-lg bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm"
    >
      {text}
    </p>
  );
}
