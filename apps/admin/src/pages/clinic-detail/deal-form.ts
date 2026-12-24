// The deal form's values as typed, and the two conversions: saved deal to form, form to request.
import type {
  AdminDealFeature,
  AdminDealInput,
  AdminDealsResponse,
  AdminDealVersion,
} from '../../lib/admin-api';

export interface FeatureForm {
  on: boolean;
  /** Rupees. Empty = part of the amount. */
  addon: string;
  /** Per meter. Empty = no limit. */
  limits: Record<string, string>;
}

export interface DealForm {
  templateId: string | null;
  name: string;
  billingPeriod: AdminDealInput['billing_period'];
  amount: string;
  gst: AdminDealInput['gst'];
  setupFee: string;
  discount: string;
  discountEndsOn: string;
  features: Record<string, FeatureForm>;
  trialEndsOn: string;
  startsOn: string;
  renewsOn: string;
  notes: string;
  /** Empty = now. */
  effectiveOn: string;
}

type Features = AdminDealsResponse['features'];

/** Today in India, YYYY-MM-DD. */
export function istToday(): string {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}

export function paiseToRupees(paise: number): string {
  return paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2);
}

export const PERIOD_WORDS = {
  monthly: 'a month',
  quarterly: 'a quarter',
  yearly: 'a year',
} as const;

/** The exact price, for example "₹1,999.50 a month" or "₹2,499 a month, GST extra". */
export function dealPriceText(
  deal: Pick<AdminDealVersion, 'amount_paise' | 'billing_period' | 'gst'>,
): string {
  const price = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: deal.amount_paise % 100 === 0 ? 0 : 2,
  }).format(deal.amount_paise / 100);
  const gst = deal.gst === 'none' ? '' : `, GST ${deal.gst}`;
  return `₹${price} ${PERIOD_WORDS[deal.billing_period]}${gst}`;
}

/** "1499" or "1499.50" as whole paise, without floating point. null = not an amount. */
export function rupeesToPaise(text: string): number | null {
  const m = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(text.trim().replaceAll(',', ''));
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null;
}

function featureForms(
  features: Features,
  saved: Record<string, AdminDealFeature>,
): Record<string, FeatureForm> {
  return Object.fromEntries(
    features.map((f) => {
      const has = saved[f.id];
      const keys = [...new Set([...f.meters.map((m) => m.key), ...Object.keys(has?.limits ?? {})])];
      return [
        f.id,
        {
          on: has !== undefined,
          addon: has && has.addon_price_paise !== null ? paiseToRupees(has.addon_price_paise) : '',
          limits: Object.fromEntries(keys.map((k) => [k, String(has?.limits[k] ?? '')])),
        },
      ];
    }),
  );
}

export function formFromDeal(deal: AdminDealVersion | undefined, features: Features): DealForm {
  return {
    templateId: deal?.template_plan_id ?? null,
    name: deal?.name ?? '',
    billingPeriod: deal?.billing_period ?? 'monthly',
    amount: deal ? paiseToRupees(deal.amount_paise) : '',
    gst: deal?.gst ?? 'none',
    setupFee: paiseToRupees(deal?.setup_fee_paise ?? 0),
    discount: paiseToRupees(deal?.discount_paise ?? 0),
    discountEndsOn: deal?.discount_ends_on ?? '',
    features: featureForms(features, deal?.features ?? {}),
    trialEndsOn: deal?.trial_ends_on ?? '',
    startsOn: deal?.starts_on ?? istToday(),
    renewsOn: deal?.renews_on ?? '',
    notes: deal?.notes ?? '',
    effectiveOn: '',
  };
}

/** Copies a template's name, price and features into the form. Dates and notes stay. */
export function applyTemplate(
  form: DealForm,
  template: AdminDealsResponse['templates'][number],
  features: Features,
): DealForm {
  return {
    ...form,
    templateId: template.id,
    name: template.name,
    billingPeriod: 'monthly',
    amount: paiseToRupees(template.monthly_price_paise),
    features: featureForms(features, template.features),
  };
}

/** The request, or what is wrong in plain words. */
export function toDealInput(
  form: DealForm,
  basedOnVersion: number,
): { input: AdminDealInput } | { problem: string } {
  const amount = rupeesToPaise(form.amount);
  const setupFee = rupeesToPaise(form.setupFee || '0');
  const discount = rupeesToPaise(form.discount || '0');
  if (!form.name.trim()) return { problem: 'Give the deal a name.' };
  if (amount === null) return { problem: 'Enter the agreed amount in rupees.' };
  if (setupFee === null) return { problem: 'Enter the setup fee in rupees, or 0.' };
  if (discount === null) return { problem: 'Enter the discount in rupees, or 0.' };
  if (discount > amount) return { problem: 'The discount is more than the amount.' };
  if (discount > 0 && !form.discountEndsOn) {
    return { problem: 'Choose the last day of the discount.' };
  }
  if (!form.startsOn) return { problem: 'Choose the day the deal starts.' };
  if (form.renewsOn && form.renewsOn < form.startsOn) {
    return { problem: 'The renewal date is before the start date.' };
  }
  if (form.effectiveOn && form.effectiveOn <= istToday()) {
    return { problem: 'Choose a later day for this change, or leave it empty to start now.' };
  }

  const features: Record<string, AdminDealFeature> = {};
  for (const [id, f] of Object.entries(form.features)) {
    if (!f.on) continue;
    const addon = f.addon.trim() ? rupeesToPaise(f.addon) : null;
    if (f.addon.trim() && addon === null) {
      return { problem: 'Enter add-on prices in rupees, or leave them empty.' };
    }
    const limits: Record<string, number | null> = {};
    for (const [key, text] of Object.entries(f.limits)) {
      if (text.trim() && !/^\d{1,9}$/.test(text.trim())) {
        return { problem: 'Limits are whole numbers. Leave a limit empty for no limit.' };
      }
      limits[key] = text.trim() ? Number(text) : null;
    }
    features[id] = { addon_price_paise: addon, limits };
  }

  return {
    input: {
      based_on_version: basedOnVersion,
      effective_on: form.effectiveOn || null,
      template_plan_id: form.templateId,
      name: form.name.trim(),
      billing_period: form.billingPeriod,
      amount_paise: amount,
      gst: form.gst,
      setup_fee_paise: setupFee,
      discount_paise: discount,
      discount_ends_on: discount > 0 ? form.discountEndsOn : null,
      features,
      trial_ends_on: form.trialEndsOn || null,
      starts_on: form.startsOn,
      renews_on: form.renewsOn || null,
      notes: form.notes.trim() || null,
    },
  };
}
