export interface PublicBookingDoctor {
  id: string | null;
  name: string;
  specialty: string | null;
}

export interface PublicBookingSlot {
  doctorId: string | null;
  doctorName: string;
  specialty: string | null;
  slotDate: string;
  slotTime: string;
  slotTimeLabel: string;
  durationMins: number;
}

export interface PublicBookingMeta {
  clinic: {
    name: string;
    slug: string;
    city: string | null;
    state: string | null;
  };
  doctors: PublicBookingDoctor[];
  days: string[];
  slots: PublicBookingSlot[];
}

export interface PublicBookingConfirmation {
  bookingId: string;
  clinicName: string;
  doctorName: string;
  slotDate: string;
  slotTime: string;
  slotTimeLabel: string;
  durationMins: number;
  status: string;
}

export function formatClinicNameFromBookSlug(slug: string): string {
  const words = slug
    .trim()
    .split('-')
    .filter((w) => w.length > 0)
    .map((w) => (w[0]?.toUpperCase() ?? '') + w.slice(1));
  return words.length > 0 ? words.join(' ') : 'Clinic';
}

export function formatBookingDateChip(isoDate: string, todayIso?: string): string {
  const parts = isoDate.split('-').map((p) => Number.parseInt(p, 10));
  const dt = new Date(Date.UTC(parts[0] ?? 2026, (parts[1] ?? 1) - 1, parts[2] ?? 1));
  const dayMonth = new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    timeZone: 'UTC',
  }).format(dt);
  if (todayIso && isoDate === todayIso) {
    return `Today, ${dayMonth}`;
  }
  const weekday = new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    timeZone: 'UTC',
  }).format(dt);
  return `${weekday}, ${dayMonth}`;
}

export function isValidWhatsAppMobile(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) return true;
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]\d{9}$/.test(digits.slice(2))) {
    return true;
  }
  return /^\+[1-9][0-9]{7,14}$/.test(raw.trim());
}

export function getTodayIstIso(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}
