import { Choice, Dialog, Field, FilledButton, OnOff, SelectField, WordAction } from '@clinic-os/ui';
import { useMemo, useState } from 'react';
import {
  calculateInvoiceTotals,
  formatInrFromPaise,
  GST_SLAB_OPTIONS,
  parseRupeesToPaise,
  rupeesInWords,
  type CreateInvoiceInput,
  type LineItemCategory,
  type LineItemInput,
} from '../api/schemas';
import { createInvoice } from './api-client';
import { ErrorLine, Line } from './common';
import { emptyPaymentDraft, errorText, readPaymentDraft } from './money';
import { PaymentFields } from './PaymentFields';
import { PatientFinder } from './PatientFinder';
import type { BillingPatientOptionDto, UnbilledVisitDto } from './types';

interface DraftLineItem {
  key: string;
  category: LineItemCategory;
  description: string;
  quantity: string;
  unitPriceInr: string;
  gstBps: number;
}

const PRESETS: readonly { label: string; category: LineItemCategory; description: string }[] = [
  { label: 'OPD Consultation', category: 'consultation', description: 'OPD Consultation' },
  { label: 'Follow-up', category: 'consultation', description: 'Follow-up Consultation' },
  { label: 'Procedure', category: 'procedure', description: 'Minor Procedure' },
  { label: 'ECG', category: 'procedure', description: 'ECG' },
  { label: 'Dressing', category: 'procedure', description: 'Wound Dressing' },
  { label: 'Injection', category: 'consumable', description: 'Injection Administration' },
  { label: 'Lab Test', category: 'other', description: 'Lab Investigation' },
];

function makeDraftLine(
  gstBps: number,
  idx: number,
  preset?: (typeof PRESETS)[number],
): DraftLineItem {
  return {
    key: `line-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
    category: preset?.category ?? 'consultation',
    description: preset?.description ?? (idx === 0 ? 'OPD Consultation' : ''),
    quantity: '1',
    unitPriceInr: '',
    gstBps,
  };
}

export interface NewBillSavedResult {
  leftPaise: number;
  invoiceId?: string;
  printReceipt: boolean;
}

/** The new bill form. It is mounted only while open, so it starts fresh every time. */
export function NewBillDialog({
  date,
  defaultGstBps,
  gstEnabled,
  gstMode = 'exclusive',
  clinicGstin,
  visit,
  onClose,
  onSaved,
}: {
  date: string;
  defaultGstBps: number;
  gstEnabled?: boolean | undefined;
  gstMode?: 'exclusive' | 'inclusive' | undefined;
  clinicGstin: string;
  /** The visit this bill is for. null: staff find the patient first. */
  visit: UnbilledVisitDto | null;
  onClose: () => void;
  /** Called once the bill is saved, with what is still due on it. */
  onSaved: (result: NewBillSavedResult) => Promise<void>;
}) {
  const initialGstOn = gstEnabled ?? defaultGstBps > 0;
  const fallbackGstBps = initialGstOn ? defaultGstBps : defaultGstBps > 0 ? defaultGstBps : 1800;

  const [patient, setPatient] = useState<BillingPatientOptionDto | null>(null);
  const patientId = visit?.patient_id ?? patient?.id;
  const [includeGst, setIncludeGst] = useState<boolean>(initialGstOn);
  const [draftLines, setDraftLines] = useState<DraftLineItem[]>(() => [
    makeDraftLine(initialGstOn ? fallbackGstBps : 0, 0),
  ]);
  const [gstin, setGstin] = useState(clinicGstin);
  const [payNow, setPayNow] = useState(true);
  const [payDraft, setPayDraft] = useState(emptyPaymentDraft());
  const [printAfter, setPrintAfter] = useState(false);
  /** Shown after the server says the visit's fee is already on a bill or in the fee tally. */
  const [askSeparate, setAskSeparate] = useState(false);
  const [notForVisit, setNotForVisit] = useState(false);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleGst = (on: boolean) => {
    setIncludeGst(on);
    setDraftLines((prev) =>
      prev.map((line) => ({
        ...line,
        gstBps: on ? (line.gstBps > 0 ? line.gstBps : fallbackGstBps) : 0,
      })),
    );
  };

  const applyPreset = (preset: (typeof PRESETS)[number]) => {
    setDraftLines((prev) => {
      const emptyIdx = prev.findIndex((l) => !l.description.trim() && !l.unitPriceInr.trim());
      if (emptyIdx >= 0) {
        return prev.map((l, i) =>
          i === emptyIdx ? { ...l, category: preset.category, description: preset.description } : l,
        );
      }
      return [...prev, makeDraftLine(includeGst ? fallbackGstBps : 0, prev.length, preset)];
    });
  };

  const { totals, lineTotalsByKey, calcError } = useMemo(() => {
    const map = new Map<string, number>();
    const activeKeys: string[] = [];
    const normalizedLines: LineItemInput[] = [];
    for (const line of draftLines) {
      const qty = Number.parseInt(line.quantity, 10);
      const pricePaise = parseRupeesToPaise(line.unitPriceInr);
      if (!Number.isFinite(qty) || qty < 1 || pricePaise === null) continue;
      if (qty > 1000) {
        return {
          totals: { subtotal_paise: 0, cgst_paise: 0, sgst_paise: 0, total_paise: 0 },
          lineTotalsByKey: map,
          calcError: 'Quantity must be 1,000 or less per item',
        };
      }
      if (pricePaise > 50_000_000) {
        return {
          totals: { subtotal_paise: 0, cgst_paise: 0, sgst_paise: 0, total_paise: 0 },
          lineTotalsByKey: map,
          calcError: 'Rate cannot exceed ₹5,00,000 per item',
        };
      }
      const effectiveBps = includeGst ? line.gstBps : 0;
      activeKeys.push(line.key);
      normalizedLines.push({
        category: line.category,
        description: line.description.trim() || 'Item',
        quantity: qty,
        unit_price_paise: pricePaise,
        gst_bps: effectiveBps,
      });
    }
    if (normalizedLines.length === 0) {
      return {
        totals: { subtotal_paise: 0, cgst_paise: 0, sgst_paise: 0, total_paise: 0 },
        lineTotalsByKey: map,
        calcError: null as string | null,
      };
    }
    try {
      const calculated = calculateInvoiceTotals(
        normalizedLines,
        includeGst ? gstMode : 'exclusive',
      );
      calculated.line_items.forEach((calc, idx) => {
        const key = activeKeys[idx];
        if (key) map.set(key, calc.line_total_paise);
      });
      return { totals: calculated, lineTotalsByKey: map, calcError: null as string | null };
    } catch {
      return {
        totals: { subtotal_paise: 0, cgst_paise: 0, sgst_paise: 0, total_paise: 0 },
        lineTotalsByKey: map,
        calcError: 'Invoice amount is too large',
      };
    }
  }, [draftLines, gstMode, includeGst]);

  const change = (key: string, patch: Partial<DraftLineItem>) =>
    setDraftLines((prev) => prev.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  const save = async () => {
    if (!patientId) {
      setError('Please select a patient');
      return;
    }
    if (calcError) {
      setError(calcError);
      return;
    }
    const lineItems: CreateInvoiceInput['line_items'] = [];
    for (const line of draftLines) {
      const desc = line.description.trim();
      const qty = Number.parseInt(line.quantity, 10);
      const pricePaise = parseRupeesToPaise(line.unitPriceInr);
      if (!desc || !Number.isFinite(qty) || qty < 1 || pricePaise === null) {
        setError('Please fill valid description, quantity, and amount for every line item');
        return;
      }
      if (qty > 1000) {
        setError('Quantity must be 1,000 or less per item');
        return;
      }
      if (pricePaise > 50_000_000) {
        setError('Rate cannot exceed ₹5,00,000 per item');
        return;
      }
      lineItems.push({
        category: line.category,
        description: desc,
        quantity: qty,
        unit_price_paise: pricePaise,
        gst_bps: includeGst ? line.gstBps : 0,
      });
    }

    const gstinTrimmed = includeGst ? gstin.trim().toUpperCase() : '';
    if (lineItems.some((item) => (item.gst_bps ?? 0) > 0) && !gstinTrimmed) {
      setError('Enter the clinic GSTIN, or turn GST off. GST needs a GST number.');
      return;
    }
    if (gstinTrimmed && !/^[0-9A-Z]{15}$/.test(gstinTrimmed)) {
      setError('GSTIN must be 15 letters or digits');
      return;
    }

    const paid = readPaymentDraft(payDraft, totals.total_paise);
    if (payNow && paid.problem) {
      setError(paid.problem);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const created = await createInvoice({
        patient_id: patientId,
        line_items: lineItems,
        gst_mode: includeGst ? gstMode : 'exclusive',
        invoice_date: date,
        ...(gstinTrimmed ? { clinic_gstin: gstinTrimmed } : { clinic_gstin: null }),
        payments: payNow ? paid.payments : [],
        ...(notForVisit
          ? { encounter_id: null }
          : visit
            ? { encounter_id: visit.encounter_id }
            : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      await onSaved({
        leftPaise: payNow ? paid.leftPaise : totals.total_paise,
        ...(created.invoice?.id ? { invoiceId: created.invoice.id } : {}),
        printReceipt: printAfter,
      });
    } catch (err) {
      if (
        err instanceof Error &&
        ['visit_paid_in_fee_tally', 'visit_already_billed'].includes(err.message)
      ) {
        setAskSeparate(true);
      }
      setError(errorText(err, 'The invoice was not saved. Try again.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      title="New Itemized Invoice"
      onClose={onClose}
      className="!w-[min(42rem,calc(100vw-2rem))]"
      actions={
        <>
          <WordAction onClick={onClose}>Cancel</WordAction>
          <FilledButton busy={saving} busyLabel="Issuing" onClick={() => void save()}>
            {`Issue ${formatInrFromPaise(totals.total_paise)}`}
          </FilledButton>
        </>
      }
    >
      <div data-testid="invoice-builder-drawer" className="flex flex-col gap-4">
        {visit ? (
          <p>
            <strong className="font-semibold">{visit.patient_name}</strong>
            {`, token ${visit.token_number}`}
          </p>
        ) : (
          <PatientFinder
            chosen={patient}
            onChoose={(next) => {
              setPatient(next);
              setAskSeparate(false);
              setNotForVisit(false);
            }}
          />
        )}

        <div className="flex flex-wrap items-center justify-between gap-4 bg-soma-wash px-3 py-2">
          <OnOff label="Include GST" checked={includeGst} onChange={toggleGst} />
          {includeGst ? (
            <span className="text-soma-sm text-soma-muted">
              {gstMode === 'inclusive'
                ? 'GST extracted from entered rates'
                : 'GST added on top of entered rates'}
            </span>
          ) : (
            <span className="text-soma-sm text-soma-muted">No GST applied</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="text-soma-sm text-soma-muted">Quick add:</span>
          {PRESETS.map((preset) => (
            <WordAction key={preset.label} onClick={() => applyPreset(preset)}>
              {preset.label}
            </WordAction>
          ))}
        </div>

        {draftLines.map((line, idx) => {
          const rowTotal = lineTotalsByKey.get(line.key);
          return (
            <fieldset key={line.key} className="flex flex-col gap-2 bg-soma-wash p-3">
              <legend className="sr-only">{`Item ${idx + 1}`}</legend>
              <div className="flex flex-wrap items-end gap-4">
                <SelectField
                  label="Category"
                  aria-label={`Category for item ${idx + 1}`}
                  value={line.category}
                  onChange={(e) =>
                    change(line.key, { category: e.target.value as LineItemCategory })
                  }
                >
                  <option value="consultation">Consult</option>
                  <option value="procedure">Procedure</option>
                  <option value="consumable">Consumable</option>
                  <option value="other">Other</option>
                </SelectField>
                <Field
                  label="Description"
                  aria-label={`Description for item ${idx + 1}`}
                  className="min-w-[10rem] flex-1"
                  value={line.description}
                  onChange={(e) => change(line.key, { description: e.target.value })}
                />
                {draftLines.length > 1 ? (
                  <WordAction
                    aria-label={`Remove item ${idx + 1}`}
                    onClick={() => setDraftLines((prev) => prev.filter((x) => x.key !== line.key))}
                  >
                    Remove
                  </WordAction>
                ) : null}
              </div>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Field
                  label="Qty"
                  type="number"
                  min={1}
                  step={1}
                  value={line.quantity}
                  onChange={(e) => change(line.key, { quantity: e.target.value })}
                />
                <Field
                  label="Rate (₹)"
                  inputMode="decimal"
                  value={line.unitPriceInr}
                  onChange={(e) => change(line.key, { unitPriceInr: e.target.value })}
                />
                {includeGst ? (
                  <SelectField
                    label="GST"
                    value={line.gstBps}
                    onChange={(e) => change(line.key, { gstBps: Number(e.target.value) })}
                  >
                    {GST_SLAB_OPTIONS.map((slab) => (
                      <option key={slab.bps} value={slab.bps}>
                        {slab.label}
                      </option>
                    ))}
                  </SelectField>
                ) : (
                  <div className="flex flex-col justify-end pb-1 text-soma-sm text-soma-muted">
                    GST 0%
                  </div>
                )}
                <div className="flex flex-col justify-end pb-1 text-right tabular-nums">
                  <span className="text-soma-sm text-soma-muted">Line total</span>
                  <span className="font-semibold">
                    {rowTotal !== undefined ? formatInrFromPaise(rowTotal) : '—'}
                  </span>
                </div>
              </div>
            </fieldset>
          );
        })}
        <WordAction
          className="self-start"
          onClick={() =>
            setDraftLines((prev) => [
              ...prev,
              makeDraftLine(includeGst ? fallbackGstBps : 0, prev.length),
            ])
          }
        >
          Add item
        </WordAction>

        <div className="bg-soma-band p-3">
          <Line label="Subtotal" paise={totals.subtotal_paise} />
          {includeGst || totals.cgst_paise > 0 || totals.sgst_paise > 0 ? (
            <>
              <Line label="CGST" paise={totals.cgst_paise} />
              <Line label="SGST" paise={totals.sgst_paise} />
            </>
          ) : null}
          <Line label="Total" paise={totals.total_paise} strong />
          {totals.total_paise > 0 ? (
            <p className="mt-1 text-right text-soma-sm text-soma-muted">
              {rupeesInWords(totals.total_paise)}
            </p>
          ) : null}
        </div>

        {includeGst ? (
          <Field
            label="Clinic GSTIN"
            maxLength={15}
            value={gstin}
            onChange={(e) => setGstin(e.target.value.toUpperCase())}
          />
        ) : null}
        <Choice
          label="Payment"
          options={[
            { value: 'now', label: 'Paid now' },
            { value: 'later', label: 'Leave due' },
          ]}
          value={payNow ? 'now' : 'later'}
          onChange={(v) => setPayNow(v === 'now')}
        />
        {payNow ? (
          <PaymentFields draft={payDraft} duePaise={totals.total_paise} onChange={setPayDraft} />
        ) : null}

        <OnOff label="Print receipt after issuing" checked={printAfter} onChange={setPrintAfter} />

        {askSeparate ? (
          <label className="flex min-h-[44px] items-start gap-3">
            <input
              type="checkbox"
              checked={notForVisit}
              onChange={(e) => setNotForVisit(e.target.checked)}
              className="mt-1 h-4 w-4"
            />
            This bill is for something else, not the fee of this visit
          </label>
        ) : null}

        <Field
          label="Note (optional)"
          maxLength={240}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        {calcError || error ? (
          <ErrorLine message={calcError ?? error ?? ''} onDismiss={() => setError(null)} />
        ) : null}
      </div>
    </Dialog>
  );
}
