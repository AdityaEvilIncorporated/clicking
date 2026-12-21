import { Calendar, ExternalLink, MessageCircle, Plus, XCircle } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  checkInBooking,
  createBooking,
  fetchClinicSummary,
  fetchSchedule,
  updateBooking,
  type AppointmentBooking,
  type AppointmentDoctor,
  type ClinicSummary,
  type ScheduleDay,
} from './api-client';

function todayIst(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function formatReadableDate(iso: string): string {
  const parts = iso.split('-').map((p) => Number.parseInt(p, 10));
  const dt = new Date(Date.UTC(parts[0] ?? 2026, (parts[1] ?? 1) - 1, parts[2] ?? 1));
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(dt);
}

function formatShortDay(iso: string): string {
  const parts = iso.split('-').map((p) => Number.parseInt(p, 10));
  const dt = new Date(Date.UTC(parts[0] ?? 2026, (parts[1] ?? 1) - 1, parts[2] ?? 1));
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    timeZone: 'UTC',
  }).format(dt);
}

function formatTime12h(hhmm: string): string {
  const m = /^(\d{2}):(\d{2})/.exec(hhmm);
  if (!m) return hhmm;
  const h24 = Number.parseInt(m[1] ?? '0', 10);
  const mins = m[2] ?? '00';
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${mins} ${period}`;
}

function statusPill(status: AppointmentBooking['status']): { label: string; className: string } {
  switch (status) {
    case 'checked_in':
      return {
        label: 'Checked-In',
        className: 'bg-safety-green-bg text-on-safety-green-bg',
      };
    case 'completed':
      return {
        label: 'Completed',
        className: 'bg-light-surface-container text-light-on-surface-variant',
      };
    case 'cancelled':
      return {
        label: 'Cancelled',
        className: 'bg-safety-red-bg text-on-safety-red-bg',
      };
    case 'no_show':
      return {
        label: 'No-Show',
        className: 'bg-safety-amber-bg text-on-safety-amber-bg',
      };
    default:
      return {
        label: 'Booked',
        className: 'bg-light-primary-container text-light-on-primary-container',
      };
  }
}

export default function AppointmentsPage() {
  const [selectedDate, setSelectedDate] = useState<string>(() => todayIst());
  const [view, setView] = useState<'day' | 'week'>('day');
  const [selectedDoctorId, setSelectedDoctorId] = useState<string>('');
  const [doctors, setDoctors] = useState<AppointmentDoctor[]>([]);
  const [days, setDays] = useState<ScheduleDay[]>([]);
  const [clinic, setClinic] = useState<ClinicSummary | null>(null);
  const [loading, setLoading] = useState(true);

  // Right-side New Appointment drawer state (matches Stitch a7 65/35 layout).
  const [patientInput, setPatientInput] = useState('');
  const [patientName, setPatientName] = useState('');
  const [patientPhone, setPatientPhone] = useState('');
  const [slotDate, setSlotDate] = useState<string>(() => todayIst());
  const [slotTime, setSlotTime] = useState('10:30');
  const [drawerDoctorId, setDrawerDoctorId] = useState<string>('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [busyBookingId, setBusyBookingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string; whatsappUrl?: string } | null>(null);

  const loadSchedule = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchSchedule({
        date: selectedDate,
        view,
        ...(selectedDoctorId ? { doctorId: selectedDoctorId } : {}),
      });
      setDoctors(data.doctors);
      setDays(data.days);
      if (!drawerDoctorId && data.doctors[0]?.id) {
        setDrawerDoctorId(data.doctors[0].id);
      }
    } catch {
      // Keep calm empty state when API is mocked or offline during SSR.
    } finally {
      setLoading(false);
    }
  }, [selectedDate, view, selectedDoctorId, drawerDoctorId]);

  useEffect(() => {
    void loadSchedule();
  }, [loadSchedule]);

  useEffect(() => {
    let active = true;
    void fetchClinicSummary().then((summary) => {
      if (active && summary) setClinic(summary);
    });
    return () => {
      active = false;
    };
  }, []);

  const headingDoctor = useMemo(() => {
    if (selectedDoctorId) {
      return doctors.find((d) => d.id === selectedDoctorId)?.name ?? 'Clinic Schedule';
    }
    return doctors[0]?.name ?? 'Clinic Schedule';
  }, [doctors, selectedDoctorId]);

  const bookingLinkPath = clinic?.slug ? `/p/book/${clinic.slug}` : null;

  function pickAvailableSlot(date: string, time: string, doctorId: string | null) {
    setSlotDate(date);
    setSlotTime(time);
    if (doctorId) setDrawerDoctorId(doctorId);
    setFeedback(null);
  }

  function handlePatientFieldChange(val: string) {
    setPatientInput(val);
    const digits = val.replace(/\D/g, '');
    if (digits.length >= 10) {
      setPatientPhone(val.trim());
    } else {
      setPatientName(val.trim());
    }
  }

  async function handleCreateBooking(e: FormEvent) {
    e.preventDefault();
    const resolvedPhone = patientPhone.trim() || (patientInput.replace(/\D/g, '').length >= 10 ? patientInput.trim() : '');
    const resolvedName = patientName.trim() || (resolvedPhone ? 'Walk-in Patient' : patientInput.trim());

    if (!resolvedPhone) {
      setFeedback({ kind: 'error', text: 'Enter a valid 10-digit WhatsApp mobile number.' });
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      const created = await createBooking({
        patientName: resolvedName || 'Patient',
        patientPhone: resolvedPhone,
        doctorId: drawerDoctorId || null,
        slotDate,
        slotTime,
        reason: reason.trim() || null,
      });
      setPatientInput('');
      setPatientName('');
      setPatientPhone('');
      setReason('');
      setFeedback({
        kind: 'ok',
        text: `Booked ${created.patientName} for ${formatShortDay(created.slotDate)} at ${created.slotTimeLabel}.`,
        whatsappUrl: created.whatsappUrl,
      });
      await loadSchedule();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not book appointment.',
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCheckIn(booking: AppointmentBooking) {
    setBusyBookingId(booking.id);
    setFeedback(null);
    try {
      const res = await checkInBooking(booking.id);
      setFeedback({
        kind: 'ok',
        text: `${booking.patientName} checked in to queue as token ${res.token}.`,
      });
      await loadSchedule();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Check-in failed.',
      });
    } finally {
      setBusyBookingId(null);
    }
  }

  async function handleStatusUpdate(
    bookingId: string,
    status: 'cancelled' | 'no_show',
  ) {
    setBusyBookingId(bookingId);
    setFeedback(null);
    try {
      await updateBooking(bookingId, { status });
      await loadSchedule();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not update booking.',
      });
    } finally {
      setBusyBookingId(null);
    }
  }

  return (
    <section
      data-dock-page="appointments"
      className="min-h-full bg-light-background text-light-on-background flex flex-col"
    >
      <header className="h-[52px] bg-light-surface border-b border-light-outline-variant px-gutter-xl flex items-center justify-between gap-gutter-md sticky top-0 z-20">
        <div className="flex items-center gap-gutter-sm min-w-0">
          <div className="w-7 h-7 rounded bg-light-primary text-light-on-primary flex items-center justify-center shrink-0">
            <Calendar className="w-4 h-4" aria-hidden="true" />
          </div>
          <span className="font-title text-title-md text-light-on-surface truncate">
            {clinic?.name ? `${clinic.name} · Appointments` : 'Appointments'}
          </span>
        </div>

        <div className="flex items-center gap-gutter-md shrink-0">
          {bookingLinkPath && (
            <a
              href={bookingLinkPath}
              target="_blank"
              rel="noreferrer"
              className="hidden sm:inline-flex items-center gap-gutter-xs font-label text-label-sm text-light-primary hover:underline"
            >
              Public Booking Link
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            </a>
          )}
          <span className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
            {formatReadableDate(selectedDate)}
          </span>
        </div>
      </header>

      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[65fr_35fr] min-h-0">
        {/* Left 65%: Airy Day / Week Slot Grid */}
        <div className="p-gutter-xl flex flex-col gap-gutter-md border-b lg:border-b-0 lg:border-r border-light-outline-variant">
          <div className="flex flex-wrap items-center justify-between gap-gutter-md">
            <div className="flex flex-wrap items-center gap-gutter-md">
              <h1 className="font-headline text-headline-md text-light-on-surface">
                {headingDoctor}
              </h1>
              {doctors.length > 1 && (
                <select
                  aria-label="Filter by doctor"
                  value={selectedDoctorId}
                  onChange={(e) => setSelectedDoctorId(e.target.value)}
                  className="min-h-[36px] px-gutter-sm rounded border border-light-outline-variant bg-light-surface font-body text-body-sm text-light-on-surface"
                >
                  <option value="">All Doctors</option>
                  {doctors.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="flex items-center gap-gutter-sm">
              <input
                type="date"
                aria-label="Schedule date"
                value={selectedDate}
                onChange={(e) => {
                  const next = e.target.value;
                  if (next) {
                    setSelectedDate(next);
                    setSlotDate(next);
                  }
                }}
                className="min-h-[36px] px-gutter-sm rounded border border-light-outline-variant bg-light-surface font-body text-body-sm text-light-on-surface tabular-nums"
              />
              <div
                role="group"
                aria-label="Schedule view"
                className="inline-flex items-center rounded bg-light-surface border border-light-outline-variant p-gutter-xs"
              >
                <button
                  type="button"
                  aria-pressed={view === 'day'}
                  onClick={() => setView('day')}
                  className={`px-gutter-sm py-gutter-xs rounded-sm font-label text-label-sm transition-colors duration-state-change ${
                    view === 'day'
                      ? 'bg-light-primary-container text-light-on-primary-container'
                      : 'text-light-on-surface-variant hover:text-light-on-surface'
                  }`}
                >
                  Day
                </button>
                <button
                  type="button"
                  aria-pressed={view === 'week'}
                  onClick={() => setView('week')}
                  className={`px-gutter-sm py-gutter-xs rounded-sm font-label text-label-sm transition-colors duration-state-change ${
                    view === 'week'
                      ? 'bg-light-primary-container text-light-on-primary-container'
                      : 'text-light-on-surface-variant hover:text-light-on-surface'
                  }`}
                >
                  Week
                </button>
              </div>
            </div>
          </div>

          {loading ? (
            <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg font-body text-body-sm text-light-on-surface-variant">
              Loading schedule…
            </div>
          ) : days.length === 0 || days.every((d) => d.slots.length === 0) ? (
            <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-xl flex flex-col gap-gutter-xs">
              <p className="font-label text-label-lg text-light-on-surface">
                No slots configured for this {view}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Use the booking drawer on the right to schedule an appointment directly.
              </p>
            </div>
          ) : (
            days.map((day) => (
              <div key={day.date} className="flex flex-col gap-gutter-xs">
                {view === 'week' && (
                  <h2 className="font-label text-label-sm text-light-on-surface-variant pt-gutter-xs tabular-nums">
                    {formatShortDay(day.date)}
                  </h2>
                )}
                <div className="bg-light-surface border border-light-outline-variant rounded-lg divide-y divide-light-outline-variant tabular-nums">
                  {day.slots.length === 0 ? (
                    <div className="p-gutter-md font-body text-body-sm text-light-outline">
                      No slots configured
                    </div>
                  ) : (
                    day.slots.map((slot) => {
                      const booking = slot.booking;
                      const key = `${slot.slotDate}-${slot.slotTime}-${slot.doctorId ?? 'any'}`;
                      if (!booking) {
                        return (
                          <div key={key} className="p-gutter-md flex items-center justify-between gap-gutter-md">
                            <div className="flex items-center gap-gutter-lg">
                              <span className="font-mono text-mono-sm text-light-on-surface-variant w-20 shrink-0">
                                {slot.slotTimeLabel}
                              </span>
                              <span className="font-body text-body-sm text-light-outline">
                                Available Slot
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => pickAvailableSlot(slot.slotDate, slot.slotTime, slot.doctorId)}
                              className="inline-flex items-center gap-1 font-label text-label-sm text-light-primary hover:underline"
                            >
                              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                              Book
                            </button>
                          </div>
                        );
                      }

                      const pill = statusPill(booking.status);
                      const busy = busyBookingId === booking.id;
                      return (
                        <div key={key} className="p-gutter-md flex flex-wrap items-center justify-between gap-gutter-md">
                          <div className="flex items-center gap-gutter-lg min-w-0">
                            <span className="font-mono text-mono-sm text-light-on-surface-variant w-20 shrink-0">
                              {slot.slotTimeLabel}
                            </span>
                            <div className="min-w-0">
                              <p className="font-label text-label-lg text-light-on-surface truncate">
                                {booking.patientName}
                              </p>
                              <p className="font-body text-body-sm text-light-on-surface-variant truncate">
                                {booking.reason
                                  ? booking.reason
                                  : booking.source === 'public_web'
                                    ? 'Online booking'
                                    : booking.maskedPhone}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-gutter-sm shrink-0">
                            <a
                              href={booking.whatsappUrl}
                              target="_blank"
                              rel="noreferrer"
                              aria-label={`Send WhatsApp confirmation to ${booking.patientName}`}
                              className="min-h-[36px] px-gutter-sm rounded border border-light-outline-variant text-light-on-surface-variant hover:text-light-primary hover:border-light-primary inline-flex items-center"
                            >
                              <MessageCircle className="w-4 h-4" aria-hidden="true" />
                            </a>

                            {booking.status === 'booked' ? (
                              <>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleCheckIn(booking)}
                                  className="min-h-[36px] px-gutter-md rounded border border-light-primary text-light-primary font-label text-label-sm hover:bg-light-primary-container transition-colors duration-state-change"
                                >
                                  {busy ? 'Checking In…' : 'Check In to Queue'}
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  aria-label={`Cancel appointment for ${booking.patientName}`}
                                  onClick={() => void handleStatusUpdate(booking.id, 'cancelled')}
                                  className="min-h-[36px] px-gutter-xs rounded text-light-outline hover:text-safety-red inline-flex items-center"
                                >
                                  <XCircle className="w-4 h-4" aria-hidden="true" />
                                </button>
                              </>
                            ) : (
                              <span
                                className={`px-gutter-sm py-gutter-xs rounded-full font-label text-label-sm ${pill.className}`}
                              >
                                {pill.label}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Right 35%: Clean Booking Drawer */}
        <aside className="bg-light-surface p-gutter-xl flex flex-col gap-gutter-lg">
          <h2 className="font-headline text-headline-md text-light-on-surface">New Appointment</h2>

          <form onSubmit={(e) => void handleCreateBooking(e)} className="flex-1 flex flex-col gap-gutter-md">
            <label className="flex flex-col gap-gutter-xs">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                Patient Name
              </span>
              <input
                type="text"
                value={patientName}
                onChange={(e) => setPatientName(e.target.value)}
                placeholder="e.g. Sunita Verma"
                className="min-h-[44px] px-gutter-md rounded border border-light-outline-variant bg-light-surface font-body text-body-md"
              />
            </label>

            <label className="flex flex-col gap-gutter-xs">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                Patient Phone
              </span>
              <input
                type="tel"
                value={patientPhone || patientInput}
                onChange={(e) => handlePatientFieldChange(e.target.value)}
                placeholder="+91 98..."
                className="min-h-[44px] px-gutter-md rounded border border-light-outline-variant bg-light-surface font-body text-body-md tabular-nums"
              />
            </label>

            <div className="grid grid-cols-2 gap-gutter-sm">
              <label className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant">Date</span>
                <input
                  type="date"
                  value={slotDate}
                  onChange={(e) => setSlotDate(e.target.value)}
                  className="min-h-[44px] px-gutter-sm rounded border border-light-outline-variant bg-light-surface font-body text-body-md tabular-nums"
                />
              </label>
              <label className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant">Time</span>
                <input
                  type="time"
                  value={slotTime}
                  onChange={(e) => setSlotTime(e.target.value)}
                  className="min-h-[44px] px-gutter-sm rounded border border-light-outline-variant bg-light-surface font-body text-body-md tabular-nums"
                />
              </label>
            </div>

            {doctors.length > 0 && (
              <label className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant">Doctor</span>
                <select
                  value={drawerDoctorId}
                  onChange={(e) => setDrawerDoctorId(e.target.value)}
                  className="min-h-[44px] px-gutter-sm rounded border border-light-outline-variant bg-light-surface font-body text-body-md"
                >
                  {doctors.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label className="flex flex-col gap-gutter-xs">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                Reason (Optional)
              </span>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Fever, BP check"
                className="min-h-[44px] px-gutter-md rounded border border-light-outline-variant bg-light-surface font-body text-body-md"
              />
            </label>

            <p className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
              Slot: {formatTime12h(slotTime)} · {formatShortDay(slotDate)}
            </p>

            {feedback && (
              <div
                role="status"
                className={`px-gutter-md py-gutter-sm rounded font-body text-body-sm flex flex-col gap-gutter-xs ${
                  feedback.kind === 'ok'
                    ? 'bg-safety-green-bg text-on-safety-green-bg'
                    : 'bg-safety-red-bg text-on-safety-red-bg'
                }`}
              >
                <span>{feedback.text}</span>
                {feedback.whatsappUrl && (
                  <a
                    href={feedback.whatsappUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="font-label text-label-sm underline inline-flex items-center gap-1"
                  >
                    <MessageCircle className="w-3.5 h-3.5" aria-hidden="true" />
                    Open WhatsApp Confirmation
                  </a>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="mt-auto min-h-[44px] w-full rounded bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-lg transition-colors duration-state-change"
            >
              {submitting ? 'Booking…' : 'Confirm & Send WhatsApp'}
            </button>
          </form>
        </aside>
      </div>
    </section>
  );
}
