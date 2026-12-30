// Pure RFC 5545 .ics calendar invite generator for confirmed IST clinic appointments.
// Zero patient PII: includes only clinic name, doctor name, date/time, and duration.

export interface BookingIcsInput {
  bookingId: string;
  clinicName: string;
  /** The street address, when the patient chose between clinics. */
  place?: string;
  doctorName: string;
  slotDate: string; // YYYY-MM-DD (Asia/Kolkata)
  slotTime: string; // HH:MM (or HH:MM:SS) in Asia/Kolkata
  durationMins: number;
}

function escapeIcsText(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll(';', '\\;')
    .replaceAll(',', '\\,')
    .replaceAll(/\r?\n/g, '\\n');
}

function toUtcBasic(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

export function buildBookingIcs(input: BookingIcsInput): string {
  const dateParts = input.slotDate.split('-').map((p) => Number.parseInt(p, 10));
  const timeParts = input.slotTime.split(':').map((p) => Number.parseInt(p, 10));
  const year = dateParts[0] ?? 2026;
  const month = (dateParts[1] ?? 1) - 1;
  const day = dateParts[2] ?? 1;
  const hour = timeParts[0] ?? 0;
  const minute = timeParts[1] ?? 0;
  const duration =
    Number.isFinite(input.durationMins) && input.durationMins > 0 ? input.durationMins : 15;

  // IST is fixed UTC+05:30 (no DST). Subtract 330 minutes to convert to UTC.
  const startMs = Date.UTC(year, month, day, hour, minute, 0) - 330 * 60_000;
  const endMs = startMs + duration * 60_000;
  const uidSafe = input.bookingId.replace(/[^a-zA-Z0-9._-]/g, '') || 'booking';
  const summary = escapeIcsText(`Appointment with ${input.doctorName} — ${input.clinicName}`);
  const location = escapeIcsText(
    input.place ? `${input.clinicName}, ${input.place}` : input.clinicName,
  );
  const description = escapeIcsText(
    `Please arrive 10 minutes before your appointment at ${input.clinicName}.`,
  );

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Soma//Public Booking//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uidSafe}@soma.anatomlabs.in`,
    `DTSTAMP:${toUtcBasic(new Date(startMs))}`,
    `DTSTART:${toUtcBasic(new Date(startMs))}`,
    `DTEND:${toUtcBasic(new Date(endMs))}`,
    `SUMMARY:${summary}`,
    `LOCATION:${location}`,
    `DESCRIPTION:${description}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}
