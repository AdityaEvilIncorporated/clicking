import { formatBpReading, type VitalsEntryRecord } from '../api/schemas';

const WHEN = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});

/** The clinic's time for a reading, e.g. `24 Dec 2026, 9:05 pm`. */
export function formatRecordedAt(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : WHEN.format(at);
}

/** "BP 120/80, Pulse 76, ...": only what was measured. */
export function readings(v: VitalsEntryRecord): string {
  const bp = formatBpReading(v.bp_sys, v.bp_dia);
  return [
    bp && `BP ${bp}`,
    v.pulse !== null && `Pulse ${v.pulse}`,
    v.temp_f !== null && `Temperature ${v.temp_f}°F`,
    v.spo2 !== null && `SpO2 ${v.spo2}%`,
    v.weight_kg !== null && `Weight ${v.weight_kg} kg`,
    v.height_cm !== null && `Height ${v.height_cm} cm`,
  ]
    .filter(Boolean)
    .join(', ');
}
