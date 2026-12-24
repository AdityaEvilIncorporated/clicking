import type { RxDraft, Sex } from '@clinic-os/schemas';
import type { VitalsPatchPayload } from '../lib/consult-api';

export type Vitals = Record<string, string | number | undefined>;

export function formatAgeSex(age: number | null, sex: Sex | null): string {
  const s = sex === 'male' ? 'M' : sex === 'female' ? 'F' : sex === 'other' ? 'O' : '';
  if (age !== null && s) return `${age}${s}`;
  if (age !== null) return `${age}y`;
  return s;
}

export function nameWithAge(p: {
  full_name: string;
  age_years: number | null;
  sex: Sex | null;
}): string {
  const ageSex = formatAgeSex(p.age_years, p.sex);
  return ageSex ? `${p.full_name} · ${ageSex}` : p.full_name;
}

export function formatVitalsLine(vitals: Vitals): string {
  const parts: string[] = [];
  if (typeof vitals.bp === 'string' && vitals.bp.trim()) parts.push(`BP ${vitals.bp.trim()}`);
  if (typeof vitals.temp_f === 'number') parts.push(`${vitals.temp_f}°F`);
  if (typeof vitals.weight_kg === 'number') parts.push(`${vitals.weight_kg}kg`);
  if (typeof vitals.pulse === 'number') parts.push(`${vitals.pulse} bpm`);
  if (typeof vitals.spo2 === 'number') parts.push(`SpO2 ${vitals.spo2}%`);
  return parts.join(' · ');
}

/** What the doctor typed, as strings: an empty field means "not measured". */
export interface VitalsForm {
  bp: string;
  temp: string;
  weight: string;
  pulse: string;
  spo2: string;
}

const numberText = (v: string | number | undefined | null): string =>
  typeof v === 'number' ? String(v) : '';

export function vitalsToForm(vitals: Vitals, patientWeightKg: number | null): VitalsForm {
  return {
    bp: typeof vitals.bp === 'string' ? vitals.bp : '',
    temp: numberText(vitals.temp_f),
    weight: numberText(vitals.weight_kg) || numberText(patientWeightKg),
    pulse: numberText(vitals.pulse),
    spo2: numberText(vitals.spo2),
  };
}

function toNumber(raw: string, whole = false): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = whole ? Number.parseInt(trimmed, 10) : Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

export function formToVitals(form: VitalsForm): Required<VitalsPatchPayload> {
  return {
    bp: form.bp.trim(),
    temp_f: toNumber(form.temp),
    weight_kg: toNumber(form.weight),
    pulse: toNumber(form.pulse, true),
    spo2: toNumber(form.spo2, true),
  };
}

export function formatFollowUpInput(followUp: RxDraft['follow_up']): string {
  if (!followUp) return '';
  if (followUp.after_days !== null) {
    const days = `After ${followUp.after_days} ${followUp.after_days === 1 ? 'day' : 'days'}`;
    return followUp.condition ? `${days} (${followUp.condition})` : days;
  }
  return followUp.condition ?? '';
}

export function parseFollowUpInput(raw: string): RxDraft['follow_up'] {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const m =
    /(?:after\s+)?(\d{1,3})\s*(day|days|week|weeks|month|months)\b(?:\s*\(([^)]+)\))?/i.exec(
      trimmed,
    );
  if (m?.[1]) {
    const unit = (m[2] ?? 'days').toLowerCase();
    const mult = unit.startsWith('week') ? 7 : unit.startsWith('month') ? 30 : 1;
    return {
      after_days: Math.min(365, Math.max(1, Number(m[1]) * mult)),
      condition: m[3]?.trim() || null,
      source_quote: null,
    };
  }
  return { after_days: null, condition: trimmed, source_quote: null };
}

/** "fever, cough" typed in one field becomes separate items. */
export function splitItems(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function formatDateIst(iso: string, lang: 'en' | 'hi'): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  }).format(d);
}
