import type { Delivery } from '@clinic-os/station/messaging/delivery';
export type AppointmentStatus = 'booked' | 'checked_in' | 'completed' | 'cancelled' | 'no_show';

export interface AppointmentDoctor {
  id: string;
  name: string;
  specialty: string | null;
}

export interface AppointmentBooking {
  id: string;
  patientId: string | null;
  doctorId: string | null;
  doctorName: string | null;
  encounterId: string | null;
  encounterStatus?: string | null;
  tokenNumber?: number | null;
  patientPhone: string;
  maskedPhone: string;
  patientName: string;
  slotDate: string;
  slotTime: string;
  slotTimeLabel: string;
  durationMins: number;
  status: AppointmentStatus;
  reason: string | null;
  source: 'clinic' | 'public_web';
  reminderSentAt: string | null;
  /** The automatic reminder for this date and time, if there is one. */
  reminder?: Delivery | null;
  whatsappUrl: string;
  createdAt: string;
  updatedAt: string;
}

export interface AppointmentSlot {
  slotDate: string;
  slotTime: string;
  slotTimeLabel: string;
  durationMins: number;
  doctorId: string | null;
  doctorName: string;
  booking: AppointmentBooking | null;
}

export interface ScheduleDay {
  date: string;
  slots: AppointmentSlot[];
  bookings: AppointmentBooking[];
}

export interface ScheduleResponse {
  ok: true;
  date: string;
  endDate: string;
  view: 'day' | 'week';
  publicOrigin?: string | null;
  /** Everyone who sees patients here. */
  doctors: AppointmentDoctor[];
  /** The owner: may set each doctor's hours. */
  canEditHours?: boolean;
  tokenPrefix: string;
  days: ScheduleDay[];
  bookings: AppointmentBooking[];
}

export interface CreateBookingPayload {
  patientId?: string | null;
  patientName: string;
  patientPhone: string;
  doctorId?: string | null;
  slotDate: string;
  slotTime: string;
  durationMins?: number;
  reason?: string | null;
  createPatientIfMissing?: boolean;
}

export interface CheckInResult {
  ok: true;
  encounterId: string;
  patientId: string;
  tokenNumber: number;
  token: string;
  booking: AppointmentBooking;
}

export interface ClinicSummary {
  slug: string;
  name: string;
}

export async function fetchSchedule(params: {
  date: string;
  view: 'day' | 'week';
  doctorId?: string;
}): Promise<ScheduleResponse> {
  const sp = new URLSearchParams({ date: params.date, view: params.view });
  if (params.doctorId) sp.set('doctorId', params.doctorId);
  const res = await fetch(`/api/d/appointments/schedule?${sp.toString()}`, {
    credentials: 'include',
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(
      err.error === 'front_desk_only' ? 'front_desk_only' : 'Failed to load appointments schedule',
    );
  }
  return (await res.json()) as ScheduleResponse;
}

export interface HoursWindow {
  /** 0 is Sunday. */
  day: number;
  start: string;
  end: string;
}

export interface DoctorHours {
  id: string;
  name: string;
  /** null: no hours are set yet. */
  slotMins: number | null;
  windows: HoursWindow[];
}

/** One clinic whose hours this person may set, with the doctors they may set them for. */
export interface HoursClinic {
  /** null: the clinic this page is open in, when the list of clinics could not be read. */
  id: string | null;
  name: string;
  doctors: DoctorHours[];
}

const inClinic = (clinicId: string | null): Record<string, string> =>
  clinicId ? { 'x-clinic-id': clinicId } : {};

async function fetchDoctorHours(clinicId: string | null): Promise<DoctorHours[]> {
  const res = await fetch('/api/d/appointments/hours', {
    credentials: 'include',
    headers: inClinic(clinicId),
  });
  if (!res.ok) throw new Error('Could not load the hours.');
  return ((await res.json()) as { doctors: DoctorHours[] }).doctors;
}

/**
 * This clinic first, then the person's other clinics. The server checks their role in each. A
 * clinic without appointments, or that can't be read, is left out; `unread` says there was one.
 */
export async function fetchHoursClinics(): Promise<{ clinics: HoursClinic[]; unread: string[] }> {
  const res = await fetch('/api/me', { credentials: 'include' }).catch(() => null);
  const me = (res?.ok ? await res.json().catch(() => null) : null) as {
    activeClinicId?: string | null;
    memberships?: { clinic_id: string; clinic_name: string; role: string }[];
  } | null;
  const own = me?.memberships?.find((m) => m.clinic_id === me.activeClinicId);
  const others = own
    ? (me?.memberships ?? []).filter(
        (m) => m !== own && (m.role === 'owner' || m.role === 'doctor'),
      )
    : [];
  const [doctors, ...rest] = await Promise.all([
    fetchDoctorHours(own?.clinic_id ?? null),
    ...others.map((m) => fetchDoctorHours(m.clinic_id).catch(() => null)),
  ]);
  const clinics: HoursClinic[] = [
    { id: own?.clinic_id ?? null, name: own?.clinic_name ?? 'This clinic', doctors },
  ];
  const unread: string[] = [];
  others.forEach((m, i) => {
    const list = rest[i];
    if (list) clinics.push({ id: m.clinic_id, name: m.clinic_name, doctors: list });
    else unread.push(m.clinic_name);
  });
  return { clinics, unread };
}

export async function saveDoctorHours(
  clinicId: string | null,
  doctorId: string,
  hours: { slotMins: number; windows: HoursWindow[] },
): Promise<void> {
  const res = await fetch(`/api/d/appointments/hours/${encodeURIComponent(doctorId)}`, {
    method: 'PUT',
    credentials: 'include',
    headers: { 'content-type': 'application/json', ...inClinic(clinicId) },
    body: JSON.stringify(hours),
  });
  if (!res.ok) throw new Error('The hours were not saved. Try again.');
}

export async function createBooking(payload: CreateBookingPayload): Promise<AppointmentBooking> {
  const res = await fetch('/api/d/appointments/bookings', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(
      err.error === 'slot_taken'
        ? 'That slot is already booked. Choose another time.'
        : err.error === 'invalid_phone'
          ? 'Enter a valid 10-digit mobile number.'
          : 'Could not book appointment.',
    );
  }
  const body = (await res.json()) as { booking: AppointmentBooking };
  return body.booking;
}

export async function checkInBooking(bookingId: string): Promise<CheckInResult> {
  const res = await fetch(
    `/api/d/appointments/bookings/${encodeURIComponent(bookingId)}/check-in`,
    {
      method: 'POST',
      credentials: 'include',
    },
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(
      err.error === 'already_checked_in' ? 'Already checked in.' : 'Check-in failed.',
    );
  }
  return (await res.json()) as CheckInResult;
}

export interface PatientSearchHit {
  id: string;
  full_name: string;
  phone: string;
  age_years: number | null;
  sex: string | null;
}

export async function searchClinicPatients(q: string): Promise<PatientSearchHit[]> {
  const query = q.trim();
  if (query.length < 2) return [];
  try {
    const res = await fetch('/api/patients/search', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ q: query }),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as {
      patients?: PatientSearchHit[];
    };
    return (body.patients ?? []).slice(0, 6);
  } catch {
    return [];
  }
}

export async function updateBooking(
  bookingId: string,
  patch: {
    status?: 'booked' | 'completed' | 'cancelled' | 'no_show';
    slotDate?: string;
    slotTime?: string;
    doctorId?: string | null;
    durationMins?: number;
    reason?: string | null;
  },
): Promise<AppointmentBooking> {
  const res = await fetch(`/api/d/appointments/bookings/${encodeURIComponent(bookingId)}`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error === 'slot_taken' ? 'That slot is already booked.' : 'Update failed.');
  }
  const body = (await res.json()) as { booking: AppointmentBooking };
  return body.booking;
}

export async function fetchClinicSummary(): Promise<ClinicSummary | null> {
  try {
    const res = await fetch('/api/settings', { credentials: 'include' });
    if (!res.ok) return null;
    const body = (await res.json()) as { clinic?: { slug?: string; name?: string } };
    if (body.clinic?.slug) {
      return { slug: body.clinic.slug, name: body.clinic.name ?? 'Clinic' };
    }
    return null;
  } catch {
    return null;
  }
}
