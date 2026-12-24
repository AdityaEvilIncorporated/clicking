import { VitalsSchema, type Vitals } from './encounter';

/*
 * The one reader and the one writer of `encounters.vitals` (T-134).
 *
 * Until T-134 the consultation and the vitals box saved `bp` ("130/85"), `bp_sys`, `bp_dia`,
 * `temp_f`, `pulse` and `spo2`, while the front desk saved the names in `VitalsSchema`. Saved visits
 * keep what they have: `readVitals` understands both, and `mergeVitals` writes only `VitalsSchema`.
 */

type Stored = Readonly<Record<string, unknown>>;
type VitalName = keyof Vitals;
type Field = 'bp' | 'temp' | 'weight' | 'pulse' | 'spo2' | 'height' | 'rbs';

/** Where each measurement is saved, and the names it was saved under before. */
const PLACES: readonly {
  field: Field;
  label: string;
  names: readonly VitalName[];
  old: readonly string[];
}[] = [
  {
    field: 'bp',
    label: 'BP',
    names: ['bp_systolic', 'bp_diastolic'],
    old: ['bp', 'bp_sys', 'bp_dia'],
  },
  { field: 'temp', label: 'Temperature', names: ['temperature_f'], old: ['temp_f'] },
  { field: 'weight', label: 'Weight', names: ['weight_kg'], old: [] },
  { field: 'pulse', label: 'Pulse', names: ['pulse_bpm'], old: ['pulse'] },
  { field: 'spo2', label: 'SpO2', names: ['spo2_pct'], old: ['spo2'] },
  { field: 'height', label: 'Height', names: ['height_cm'], old: [] },
  { field: 'rbs', label: 'Blood sugar', names: ['rbs_mg_dl'], old: [] },
];

const BP_TEXT = /^(\d{2,3})\s*\/\s*(\d{2,3})(?:\s*mm\s*hg)?$/i;

const isBlank = (v: unknown): boolean =>
  v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return v;
  return typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v.trim()) ? Number(v) : null;
}

function checked(vitals: Vitals): Vitals | null {
  const parsed = VitalsSchema.safeParse(vitals);
  return parsed.success ? parsed.data : null;
}

function bpFromText(text: string): Vitals | null {
  const m = BP_TEXT.exec(text.trim());
  return m && checked({ bp_systolic: Number(m[1]), bp_diastolic: Number(m[2]) });
}

type Reading = { vitals: Vitals } | { unread: string } | null;

/** When a visit has both the old and the new names, the old ones were written last: at check-in
 * the front desk saved the new names, and the doctor's edit afterwards added the old ones. */
function readPlace(stored: Stored, place: (typeof PLACES)[number]): Reading {
  if (place.field === 'bp') {
    if (!isBlank(stored.bp)) {
      const text = String(stored.bp).trim();
      const vitals = bpFromText(text);
      return vitals ? { vitals } : { unread: `BP ${text}` };
    }
    const wasOld = !isBlank(stored.bp_sys) || !isBlank(stored.bp_dia);
    const [sys, dia] = wasOld
      ? [stored.bp_sys, stored.bp_dia]
      : [stored.bp_systolic, stored.bp_diastolic];
    if (isBlank(sys) && isBlank(dia)) return null;
    const vitals =
      isBlank(sys) || isBlank(dia)
        ? null
        : checked({ bp_systolic: toNumber(sys), bp_diastolic: toNumber(dia) });
    const said = (v: unknown) => (isBlank(v) ? '?' : String(v));
    return vitals?.bp_systolic != null ? { vitals } : { unread: `BP ${said(sys)}/${said(dia)}` };
  }
  const name = place.names[0] as VitalName;
  const raw = [...place.old, name].map((n) => stored[n]).find((v) => !isBlank(v));
  if (raw === undefined) return null;
  const value = toNumber(raw);
  const vitals = value === null ? null : checked({ [name]: value });
  return vitals ? { vitals } : { unread: `${place.label} ${String(raw)}` };
}

export interface ReadVitals {
  /** Only what was measured and can be read: no nulls. */
  vitals: Vitals;
  /** What is saved but can't be read as a measurement, in the words it was saved in. */
  unread: string[];
}

/** Reads the vitals of a saved visit, in either shape. Never fills in what is missing. */
export function readVitals(stored: unknown): ReadVitals {
  const out: ReadVitals = { vitals: {}, unread: [] };
  if (typeof stored !== 'object' || stored === null) return out;
  for (const place of PLACES) {
    const reading = readPlace(stored as Stored, place);
    if (!reading) continue;
    if ('vitals' in reading) Object.assign(out.vitals, reading.vitals);
    else out.unread.push(reading.unread);
  }
  return out;
}

/**
 * What to save on the visit after `change`: a value replaces, null removes, a name left out keeps
 * what is there. Old names become new ones. Anything that isn't a vital (the complaint a QR
 * check-in or a booking keeps here) and anything unreadable stays as it was saved.
 */
export function mergeVitals(stored: unknown, change: Vitals): Record<string, unknown> {
  const before: Stored = typeof stored === 'object' && stored !== null ? (stored as Stored) : {};
  const next = new Map(Object.entries(before));
  for (const place of PLACES) {
    const changed = place.names.some((n) => change[n] !== undefined);
    const reading = readPlace(before, place);
    if (!changed && reading && 'unread' in reading) continue;
    for (const n of [...place.old, ...place.names]) next.delete(n);
    const source = changed ? change : reading && 'vitals' in reading ? reading.vitals : {};
    for (const n of place.names) if (source[n] != null) next.set(n, source[n]);
  }
  return Object.fromEntries(next);
}

/** The vitals fields of a form, as typed. */
export type VitalsText = Partial<Record<Exclude<Field, 'rbs'>, string>>;

const TYPED: Readonly<
  Record<Exclude<Field, 'bp' | 'rbs'>, { name: VitalName; unit: RegExp; hint: string }>
> = {
  temp: { name: 'temperature_f', unit: /\s*°?\s*f?$/i, hint: 'Type it in °F, like 98.6.' },
  weight: { name: 'weight_kg', unit: /\s*(?:kgs?)?$/i, hint: 'Type it in kg, like 62.5.' },
  pulse: { name: 'pulse_bpm', unit: /\s*(?:bpm)?$/i, hint: 'Type a whole number, like 76.' },
  spo2: { name: 'spo2_pct', unit: /\s*%?$/, hint: 'Type a whole number, like 98.' },
  height: { name: 'height_cm', unit: /\s*(?:cms?)?$/i, hint: 'Type it in cm, like 165.' },
};

/**
 * Reads typed vitals. An empty field is null (not measured). A field that can't be read is a
 * sentence in `problems`, and the form must not be saved: half a BP is not a BP.
 */
export function parseVitalsText(form: VitalsText): { vitals: Vitals; problems: string[] } {
  const vitals: Vitals = {};
  const problems: string[] = [];
  if (form.bp !== undefined) {
    const text = form.bp.trim();
    const bp = text ? bpFromText(text) : { bp_systolic: null, bp_diastolic: null };
    if (bp) Object.assign(vitals, bp);
    else problems.push(`BP “${text}” can't be read. Type both numbers, like 120/80.`);
  }
  for (const { field, label } of PLACES) {
    if (field === 'bp' || field === 'rbs') continue;
    const typed = form[field];
    if (typed === undefined) continue;
    const { name, unit, hint } = TYPED[field];
    const text = typed.trim();
    const value = text ? toNumber(text.replace(unit, '')) : null;
    const read = text && value === null ? null : checked({ [name]: value });
    if (read) Object.assign(vitals, read);
    else problems.push(`${label} “${text}” can't be read. ${hint}`);
  }
  return { vitals, problems };
}
