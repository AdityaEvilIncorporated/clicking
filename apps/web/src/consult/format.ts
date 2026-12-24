import { parseVitalsText, type RxDraft, type Sex, type Vitals } from '@clinic-os/schemas';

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

export function formatVitalsLine(vitals: Vitals, unread: readonly string[] = []): string {
  const parts: string[] = [];
  if (vitals.bp_systolic != null && vitals.bp_diastolic != null) {
    parts.push(`BP ${vitals.bp_systolic}/${vitals.bp_diastolic}`);
  }
  if (vitals.temperature_f != null) parts.push(`${vitals.temperature_f}°F`);
  if (vitals.weight_kg != null) parts.push(`${vitals.weight_kg}kg`);
  if (vitals.height_cm != null) parts.push(`${vitals.height_cm}cm`);
  if (vitals.pulse_bpm != null) parts.push(`${vitals.pulse_bpm} bpm`);
  if (vitals.spo2_pct != null) parts.push(`SpO2 ${vitals.spo2_pct}%`);
  if (vitals.rbs_mg_dl != null) parts.push(`Sugar ${vitals.rbs_mg_dl} mg/dL`);
  return [...parts, ...unread.map((text) => `${text} (check)`)].join(' · ');
}

/** What the doctor typed, as strings: an empty field means "not measured". */
export interface VitalsForm {
  bp: string;
  temp: string;
  weight: string;
  height: string;
  pulse: string;
  spo2: string;
}

const numberText = (v: number | undefined | null): string => (v == null ? '' : String(v));

export function vitalsToForm(vitals: Vitals, patientWeightKg: number | null): VitalsForm {
  return {
    bp:
      vitals.bp_systolic != null && vitals.bp_diastolic != null
        ? `${vitals.bp_systolic}/${vitals.bp_diastolic}`
        : '',
    temp: numberText(vitals.temperature_f),
    weight: numberText(vitals.weight_kg) || numberText(patientWeightKg),
    height: numberText(vitals.height_cm),
    pulse: numberText(vitals.pulse_bpm),
    spo2: numberText(vitals.spo2_pct),
  };
}

/**
 * Reads only the fields that were changed. The front desk may have saved others since this form was
 * opened, and an old weight shown as a help is not a weight measured today.
 */
export function readVitalsForm(
  form: VitalsForm,
  shown: VitalsForm,
): { vitals: Vitals; problems: string[] } {
  const keys = Object.keys(form) as (keyof VitalsForm)[];
  return parseVitalsText(
    Object.fromEntries(
      keys.filter((k) => form[k].trim() !== shown[k].trim()).map((k) => [k, form[k]]),
    ),
  );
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
