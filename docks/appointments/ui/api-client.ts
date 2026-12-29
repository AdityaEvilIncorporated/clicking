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

export async function fetchDoctorHours(): Promise<DoctorHours[]> {
  const res = await fetch('/api/d/appointments/hours', { credentials: 'include' });
  if (!res.ok) throw new Error('Could not load the hours.');
  return ((await res.json()) as { doctors: DoctorHours[] }).doctors;
}

export async function saveDoctorHours(
  doctorId: string,
  hours: { slotMins: number; windows: HoursWindow[] },
): Promise<void> {
  const res = await fetch(`/api/d/appointments/hours/${encodeURIComponent(doctorId)}`, {
    method: 'PUT',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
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
