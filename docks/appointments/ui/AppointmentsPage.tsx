import {
  Choice,
  Dialog,
  Field,
  FilledButton,
  MessageLine,
  OfflineMessage,
  SelectField,
  SkeletonRows,
  Table,
  Tabs,
  WordAction,
} from '@clinic-os/ui';
import { deliveryWords } from '@clinic-os/station/messaging/delivery';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  checkInBooking,
  createBooking,
  fetchClinicSummary,
  fetchSchedule,
  searchClinicPatients,
  updateBooking,
  type AppointmentBooking,
  type AppointmentDoctor,
  type AppointmentSlot,
  type ClinicSummary,
  type PatientSearchHit,
  type ScheduleDay,
} from './api-client';
import { HoursDialog } from './HoursDialog';
import { WebsiteEmbedDialog } from './WebsiteEmbedDialog';

type StatusFilter = 'all' | 'free' | 'booked' | 'checked_in' | 'completed' | 'missed';

const DURATION_OPTIONS = [10, 15, 20, 30, 45, 60] as const;

function todayIst(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function addDaysIso(iso: string, days: number): string {
  const parts = iso.split('-').map((p) => Number.parseInt(p, 10));
  const dt = new Date(Date.UTC(parts[0] ?? 2026, (parts[1] ?? 1) - 1, parts[2] ?? 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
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

function statusWord(booking: AppointmentBooking): string {
  switch (booking.status) {
    case 'checked_in':
      return booking.tokenNumber ? `Checked in · Token ${booking.tokenNumber}` : 'Checked in';
    case 'completed':
      return 'Completed';
    case 'cancelled':
      return 'Cancelled';
    case 'no_show':
      return 'No-show';
    default:
      return booking.source === 'public_web' ? 'Booked online' : 'Booked';
  }
}

function bookingNote(booking: AppointmentBooking): string {
  const note =
    booking.reason || (booking.source === 'public_web' ? 'Online booking' : booking.maskedPhone);
  if (booking.reminder) return `${note}. Reminder: ${deliveryWords(booking.reminder)}`;
  return booking.reminderSentAt ? `${note}. Reminder sent` : note;
}

function matchesSearch(booking: AppointmentBooking, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  return (
    booking.patientName.toLowerCase().includes(q) ||
    booking.maskedPhone.toLowerCase().includes(q) ||
    (booking.patientPhone?.toLowerCase().includes(q) ?? false) ||
    (booking.reason?.toLowerCase().includes(q) ?? false) ||
    (booking.doctorName?.toLowerCase().includes(q) ?? false)
  );
}

function isMissed(booking: AppointmentBooking): boolean {
  return booking.status === 'cancelled' || booking.status === 'no_show';
}

const linkWord =
  'inline-flex min-h-[44px] items-center whitespace-nowrap font-semibold text-soma-pen underline-offset-4 hover:text-soma-deep hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-soma-pen md:min-h-[40px]';

function useOffline(): boolean {
  const [offline, setOffline] = useState(
    () => typeof navigator !== 'undefined' && navigator.onLine === false,
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return offline;
}

function SlotTable({
  day,
  slots,
  showDoctor,
  busyId,
  openId,
  onToggleMore,
  onBook,
  onCheckIn,
  onReschedule,
  onStatus,
}: {
  day: ScheduleDay;
  slots: readonly AppointmentSlot[];
  /** Several doctors are on the list, so each row says whose it is. */
  showDoctor: boolean;
  busyId: string | null;
  openId: string | null;
  onToggleMore: (id: string) => void;
  onBook: (slot: AppointmentSlot) => void;
  onCheckIn: (booking: AppointmentBooking) => void;
  onReschedule: (booking: AppointmentBooking) => void;
  onStatus: (
    booking: AppointmentBooking,
    status: 'booked' | 'completed' | 'cancelled' | 'no_show',
  ) => void;
}) {
  if (slots.length === 0) {
    return <p className="py-3 text-soma-muted">No matching slots on {formatShortDay(day.date)}.</p>;
  }
  return (
    <Table<AppointmentSlot>
      caption={`Appointments on ${formatShortDay(day.date)}`}
      minWidth={320}
      rows={slots}
      rowKey={(slot) => `${slot.slotDate}-${slot.slotTime}-${slot.doctorId ?? 'any'}`}
      columns={[
        {
          id: 'time',
          header: 'Time',
          cell: (slot) => (
            <span className="whitespace-nowrap tabular-nums">{slot.slotTimeLabel}</span>
          ),
        },
        ...(showDoctor
          ? [{ id: 'doctor', header: 'Doctor', cell: (slot: AppointmentSlot) => slot.doctorName }]
          : []),
        {
          id: 'patient',
          header: 'Patient',
          cell: ({ booking }) =>
            booking ? (
              <>
                <strong className="block text-soma-lg font-semibold">{booking.patientName}</strong>
                <span className="block text-soma-sm text-soma-muted">{bookingNote(booking)}</span>
                <span className="block text-soma-sm tabular-nums">{statusWord(booking)}</span>
              </>
            ) : (
              <span className="text-soma-muted">Free</span>
            ),
        },
        {
          id: 'actions',
          header: 'Actions',
          numeric: true,
          cell: (slot) => {
            const { booking } = slot;
            if (!booking) {
              return (
                <WordAction
                  className="print:hidden"
                  aria-label={`Book ${slot.slotTimeLabel} on ${formatShortDay(slot.slotDate)}${showDoctor ? ` with ${slot.doctorName}` : ''}`}
                  onClick={() => onBook(slot)}
                >
                  Book
                </WordAction>
              );
            }
            const busy = busyId === booking.id;
            const open = openId === booking.id;
            return (
              <div className="flex flex-wrap items-center justify-end gap-x-4 print:hidden">
                {booking.status === 'booked' && (
                  <WordAction
                    busy={busy}
                    busyLabel="Checking in"
                    onClick={() => onCheckIn(booking)}
                  >
                    Check in
                  </WordAction>
                )}
                <WordAction
                  aria-expanded={open}
                  aria-label={`More for ${booking.patientName}`}
                  onClick={() => onToggleMore(booking.id)}
                >
                  More
                </WordAction>
                {open && (
                  <div className="flex w-full flex-wrap justify-end gap-x-4">
                    <a
                      href={booking.whatsappUrl}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Send WhatsApp confirmation to ${booking.patientName}`}
                      className={linkWord}
                    >
                      WhatsApp
                    </a>
                    {booking.patientId && (
                      <a
                        href={`/patients/${encodeURIComponent(booking.patientId)}`}
                        className={linkWord}
                      >
                        Patient record
                      </a>
                    )}
                    {booking.status === 'booked' && (
                      <>
                        <WordAction
                          disabled={busy}
                          aria-label={`Reschedule appointment for ${booking.patientName}`}
                          onClick={() => onReschedule(booking)}
                        >
                          Reschedule
                        </WordAction>
                        <WordAction
                          disabled={busy}
                          aria-label={`Mark no-show for ${booking.patientName}`}
                          onClick={() => onStatus(booking, 'no_show')}
                        >
                          No-show
                        </WordAction>
                        <WordAction
                          disabled={busy}
                          aria-label={`Cancel appointment for ${booking.patientName}`}
                          onClick={() => onStatus(booking, 'cancelled')}
                        >
                          Cancel
                        </WordAction>
                      </>
                    )}
                    {booking.status === 'checked_in' && (
                      <WordAction
                        disabled={busy}
                        aria-label={`Mark completed for ${booking.patientName}`}
                        onClick={() => onStatus(booking, 'completed')}
                      >
                        Mark completed
                      </WordAction>
                    )}
                  </div>
                )}
              </div>
            );
          },
        },
      ]}
    />
  );
}

function MissedBookingsSection({
  bookings,
  busyId,
  onReschedule,
  onReopen,
}: {
  bookings: readonly AppointmentBooking[];
  busyId: string | null;
  onReschedule: (booking: AppointmentBooking) => void;
  onReopen: (booking: AppointmentBooking) => void;
}) {
  if (bookings.length === 0) return null;
  return (
    <section aria-label="Cancelled and no-show appointments" className="mt-6">
      <h2 className="mb-2 font-soma-head text-soma-h2 font-semibold">Cancelled and no-show</h2>
      <Table<AppointmentBooking>
        caption="Cancelled and no-show appointments"
        minWidth={320}
        rows={bookings}
        rowKey={(b) => b.id}
        columns={[
          {
            id: 'time',
            header: 'Time',
            cell: (b) => <span className="whitespace-nowrap tabular-nums">{b.slotTimeLabel}</span>,
          },
          {
            id: 'patient',
            header: 'Patient',
            cell: (b) => (
              <>
                <strong className="block text-soma-lg font-semibold">{b.patientName}</strong>
                <span className="block text-soma-sm text-soma-muted">{bookingNote(b)}</span>
                <span className="block text-soma-sm">{statusWord(b)}</span>
              </>
            ),
          },
          {
            id: 'actions',
            header: 'Actions',
            numeric: true,
            cell: (b) => (
              <div className="flex flex-wrap justify-end gap-x-4 print:hidden">
                <WordAction
                  disabled={busyId === b.id}
                  aria-label={`Reopen appointment for ${b.patientName}`}
                  onClick={() => onReopen(b)}
                >
                  Reopen
                </WordAction>
                <WordAction
                  disabled={busyId === b.id}
                  aria-label={`Reschedule appointment for ${b.patientName}`}
                  onClick={() => onReschedule(b)}
                >
                  Reschedule
                </WordAction>
              </div>
            ),
          },
        ]}
      />
    </section>
  );
}

function WeekTable({
  days,
  onOpenDay,
  onBookSlot,
}: {
  days: readonly ScheduleDay[];
  onOpenDay: (date: string) => void;
  onBookSlot: (slot: AppointmentSlot) => void;
}) {
  return (
    <Table<ScheduleDay>
      caption="Appointments this week"
      minWidth={320}
      rows={days}
      rowKey={(day) => day.date}
      columns={[
        {
          id: 'day',
          header: 'Day',
          cell: (day) => (
            <WordAction onClick={() => onOpenDay(day.date)}>{formatShortDay(day.date)}</WordAction>
          ),
        },
        {
          id: 'booked',
          header: 'Booked',
          cell: (day) => (
            <span className="tabular-nums">
              {
                day.slots.filter(
                  (s) =>
                    s.booking && s.booking.status !== 'cancelled' && s.booking.status !== 'no_show',
                ).length
              }
            </span>
          ),
        },
        {
          id: 'checked_in',
          header: 'Checked in',
          cell: (day) => (
            <span className="tabular-nums">
              {day.slots.filter((s) => s.booking?.status === 'checked_in').length}
            </span>
          ),
        },
        {
          id: 'free',
          header: 'Free',
          cell: (day) => (
            <span className="tabular-nums">{day.slots.filter((s) => !s.booking).length}</span>
          ),
        },
        {
          id: 'first',
          header: 'First free slot',
          cell: (day) => {
            const first = day.slots.find((s) => !s.booking);
            if (!first) return day.slots.length === 0 ? 'No slots' : 'Full';
            return (
              <div className="flex flex-wrap items-center gap-x-3">
                <span className="tabular-nums">{first.slotTimeLabel}</span>
                <WordAction
                  className="print:hidden"
                  aria-label={`Book ${first.slotTimeLabel} on ${formatShortDay(first.slotDate)}`}
                  onClick={() => onBookSlot(first)}
                >
                  Book
                </WordAction>
              </div>
            );
          },
        },
      ]}
    />
  );
}

function RescheduleDialog({
  booking,
  doctors,
  saving,
  error,
  onClose,
  onSave,
}: {
  booking: AppointmentBooking;
  doctors: readonly AppointmentDoctor[];
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (patch: {
    slotDate: string;
    slotTime: string;
    doctorId: string | null;
    durationMins: number;
    reason: string | null;
    status?: 'booked';
  }) => void;
}) {
  const [date, setDate] = useState(booking.slotDate);
  const [time, setTime] = useState(booking.slotTime);
  const [doctorId, setDoctorId] = useState(booking.doctorId ?? '');
  const [durationMins, setDurationMins] = useState(booking.durationMins || 15);
  const [nextReason, setNextReason] = useState(booking.reason ?? '');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSave({
      slotDate: date,
      slotTime: time,
      doctorId: doctorId || null,
      durationMins,
      reason: nextReason.trim() || null,
      ...(isMissed(booking) ? { status: 'booked' as const } : {}),
    });
  };

  return (
    <Dialog
      open
      title="Reschedule appointment"
      onClose={onClose}
      actions={
        <>
          <WordAction disabled={saving} onClick={onClose}>
            Close
          </WordAction>
          <FilledButton
            type="submit"
            form="reschedule-booking-form"
            busy={saving}
            busyLabel="Saving"
          >
            Save changes
          </FilledButton>
        </>
      }
    >
      <form id="reschedule-booking-form" onSubmit={submit} className="flex flex-col gap-3">
        <p className="font-semibold">{booking.patientName}</p>
        <div className="flex flex-wrap gap-3">
          <Field
            label="Date"
            type="date"
            required
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="flex-1"
          />
          <Field
            label="Time"
            type="time"
            required
            value={time}
            onChange={(e) => setTime(e.target.value)}
            className="flex-1"
          />
        </div>
        <div className="flex flex-wrap gap-3">
          {doctors.length > 0 && (
            <SelectField
              label="Doctor"
              value={doctorId}
              onChange={(e) => setDoctorId(e.target.value)}
              className="flex-[2]"
            >
              <option value="">Any doctor</option>
              {doctors.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </SelectField>
          )}
          <SelectField
            label="Duration"
            value={String(durationMins)}
            onChange={(e) => setDurationMins(Number(e.target.value))}
            className="flex-1"
          >
            {[...new Set([...DURATION_OPTIONS, durationMins])]
              .sort((a, b) => a - b)
              .map((m) => (
                <option key={m} value={m}>
                  {m} min
                </option>
              ))}
          </SelectField>
        </div>
        <Field
          label="Reason, if known"
          value={nextReason}
          onChange={(e) => setNextReason(e.target.value)}
        />
        {error && <MessageLine tone="danger" lead={error} />}
      </form>
    </Dialog>
  );
}

export default function AppointmentsPage() {
  const [selectedDate, setSelectedDate] = useState<string>(() => todayIst());
  const [view, setView] = useState<'day' | 'week'>('day');
  const [selectedDoctorId, setSelectedDoctorId] = useState<string>('');
  const [doctors, setDoctors] = useState<AppointmentDoctor[]>([]);
  const [publicOrigin, setPublicOrigin] = useState<string | null>(null);
  const [days, setDays] = useState<ScheduleDay[]>([]);
  const [canEditHours, setCanEditHours] = useState(false);
  const [hoursOpen, setHoursOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [hoursSavedFor, setHoursSavedFor] = useState<string | null>(null);
  const [clinic, setClinic] = useState<ClinicSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  // Right-side New Appointment drawer state (matches Stitch a7 65/35 layout).
  const [patientLookup, setPatientLookup] = useState('');
  const [lookupHits, setLookupHits] = useState<PatientSearchHit[]>([]);
  const [selectedPatient, setSelectedPatient] = useState<{ id: string; phone: string } | null>(
    null,
  );
  const [patientName, setPatientName] = useState('');
  const [patientPhone, setPatientPhone] = useState('');
  const [slotDate, setSlotDate] = useState<string>(() => todayIst());
  const [slotTime, setSlotTime] = useState('10:30');
  const [durationMins, setDurationMins] = useState(15);
  const [drawerDoctorId, setDrawerDoctorId] = useState<string>('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [busyBookingId, setBusyBookingId] = useState<string | null>(null);
  const [openBookingId, setOpenBookingId] = useState<string | null>(null);
  const [rescheduleTarget, setRescheduleTarget] = useState<AppointmentBooking | null>(null);
  const [rescheduleBusy, setRescheduleBusy] = useState(false);
  const [rescheduleError, setRescheduleError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  /** The server said this person (a doctor) doesn't do front desk work. */
  const [frontDeskOnly, setFrontDeskOnly] = useState(false);
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null);
  const offline = useOffline();
  const [feedback, setFeedback] = useState<{
    kind: 'ok' | 'error';
    text: string;
    whatsappUrl?: string;
  } | null>(null);

  const loadSchedule = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const data = await fetchSchedule({
        date: selectedDate,
        view,
        ...(selectedDoctorId ? { doctorId: selectedDoctorId } : {}),
      });
      setDoctors(data.doctors);
      setPublicOrigin(data.publicOrigin ?? null);
      setDays(data.days);
      setCanEditHours(data.canEditHours === true);
      setDrawerDoctorId((current) => current || selectedDoctorId || data.doctors[0]?.id || '');
    } catch (err) {
      setFrontDeskOnly(err instanceof Error && err.message === 'front_desk_only');
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, [selectedDate, view, selectedDoctorId]);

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

  // Debounced patient lookup in New Appointment drawer.
  useEffect(() => {
    const q = patientLookup.trim();
    if (q.length < 2) {
      setLookupHits([]);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      void searchClinicPatients(q).then((hits) => {
        if (active) setLookupHits(hits);
      });
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [patientLookup]);

  const headingDoctor = useMemo(() => {
    if (selectedDoctorId) {
      return doctors.find((d) => d.id === selectedDoctorId)?.name ?? 'Clinic schedule';
    }
    if (doctors.length > 1) return 'All doctors';
    return doctors[0]?.name ?? 'Clinic schedule';
  }, [doctors, selectedDoctorId]);

  const summary = useMemo(() => {
    let booked = 0;
    let checkedIn = 0;
    let completed = 0;
    let free = 0;
    let missed = 0;
    for (const day of days) {
      for (const s of day.slots) {
        if (!s.booking) {
          free += 1;
        } else if (s.booking.status === 'booked') {
          booked += 1;
        } else if (s.booking.status === 'checked_in') {
          checkedIn += 1;
        } else if (s.booking.status === 'completed') {
          completed += 1;
        }
      }
      for (const b of day.bookings ?? []) {
        if (isMissed(b)) missed += 1;
      }
    }
    return { booked, checkedIn, completed, free, missed };
  }, [days]);

  const bookingLinkUrl =
    clinic?.slug && publicOrigin ? `${publicOrigin}/p/book/${clinic.slug}` : null;

  function pickAvailableSlot(
    date: string,
    time: string,
    doctorId: string | null,
    slotDuration?: number,
  ) {
    setSlotDate(date);
    setSlotTime(time);
    if (doctorId) setDrawerDoctorId(doctorId);
    if (slotDuration) setDurationMins(slotDuration);
    setFeedback(null);
  }

  function applyPatientHit(hit: PatientSearchHit) {
    setSelectedPatient({ id: hit.id, phone: hit.phone });
    setPatientName(hit.full_name);
    setPatientPhone(hit.phone);
    setPatientLookup('');
    setLookupHits([]);
    setFeedback(null);
  }

  async function handleCreateBooking(e: FormEvent) {
    e.preventDefault();
    const resolvedPhone = patientPhone.trim();
    const resolvedName = patientName.trim();

    if (!resolvedPhone) {
      setFeedback({ kind: 'error', text: 'Enter a valid 10-digit WhatsApp mobile number.' });
      return;
    }

    const matchedPatientId =
      selectedPatient && selectedPatient.phone === resolvedPhone ? selectedPatient.id : null;

    setSubmitting(true);
    setFeedback(null);
    try {
      const created = await createBooking({
        ...(matchedPatientId ? { patientId: matchedPatientId } : {}),
        patientName: resolvedName || 'Walk-in Patient',
        patientPhone: resolvedPhone,
        doctorId: drawerDoctorId || null,
        slotDate,
        slotTime,
        durationMins,
        reason: reason.trim() || null,
      });
      setSelectedPatient(null);
      setPatientLookup('');
      setLookupHits([]);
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
    status: 'booked' | 'completed' | 'cancelled' | 'no_show',
  ) {
    setBusyBookingId(bookingId);
    setFeedback(null);
    try {
      await updateBooking(bookingId, { status });
      setOpenBookingId(null);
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

  async function handleRescheduleSave(patch: {
    slotDate: string;
    slotTime: string;
    doctorId: string | null;
    durationMins: number;
    reason: string | null;
    status?: 'booked';
  }) {
    if (!rescheduleTarget) return;
    setRescheduleBusy(true);
    setRescheduleError(null);
    try {
      const updated = await updateBooking(rescheduleTarget.id, patch);
      setRescheduleTarget(null);
      setOpenBookingId(null);
      setFeedback({
        kind: 'ok',
        text: `Rescheduled ${updated.patientName} to ${formatShortDay(updated.slotDate)} at ${updated.slotTimeLabel}.`,
        whatsappUrl: updated.whatsappUrl,
      });
      await loadSchedule();
    } catch (err) {
      setRescheduleError(err instanceof Error ? err.message : 'Could not reschedule appointment.');
    } finally {
      setRescheduleBusy(false);
    }
  }

  async function copyBookingLink() {
    if (!bookingLinkUrl) return;
    try {
      await navigator.clipboard.writeText(bookingLinkUrl);
      setCopied('yes');
    } catch {
      setCopied('failed');
    }
  }

  function changeDate(next: string) {
    setSelectedDate(next);
    setSlotDate(next);
  }

  function shiftDate(direction: -1 | 1) {
    changeDate(addDaysIso(selectedDate, direction * (view === 'week' ? 7 : 1)));
  }

  const trimmedQuery = searchQuery.trim();

  const noSlots =
    days.length === 0 ||
    (days.every((d) => d.slots.length === 0) &&
      days.every((d) => !(d.bookings ?? []).some(isMissed)));

  const schedule = loading ? (
    <SkeletonRows rows={5} label="Loading schedule" />
  ) : noSlots ? (
    loadFailed ? null : (
      <p className="py-3">
        <strong className="block font-semibold">No appointment hours for this {view}</strong>
        <span className="text-soma-muted">
          {canEditHours
            ? 'Set each doctor’s days and times under Appointment hours, or book directly with the form.'
            : 'Use the New appointment form to book directly.'}
        </span>
      </p>
    )
  ) : view === 'week' ? (
    <WeekTable
      days={days}
      onOpenDay={(date) => {
        changeDate(date);
        setView('day');
      }}
      onBookSlot={(slot) =>
        pickAvailableSlot(slot.slotDate, slot.slotTime, slot.doctorId, slot.durationMins)
      }
    />
  ) : (
    days.map((day) => {
      const filteredSlots = day.slots.filter((s) => {
        if (statusFilter === 'free') return !s.booking && !trimmedQuery;
        if (statusFilter === 'missed') return false;
        if (statusFilter !== 'all' && s.booking?.status !== statusFilter) return false;
        if (trimmedQuery) {
          return s.booking ? matchesSearch(s.booking, trimmedQuery) : false;
        }
        return true;
      });
      const missedBookings = (day.bookings ?? []).filter(
        (b) =>
          isMissed(b) &&
          (statusFilter === 'all' || statusFilter === 'missed') &&
          matchesSearch(b, trimmedQuery),
      );
      return (
        <div key={day.date}>
          {statusFilter !== 'missed' && (
            <SlotTable
              day={day}
              slots={filteredSlots}
              showDoctor={doctors.length > 1 && !selectedDoctorId}
              busyId={busyBookingId}
              openId={openBookingId}
              onToggleMore={(id) => setOpenBookingId((current) => (current === id ? null : id))}
              onBook={(slot) =>
                pickAvailableSlot(slot.slotDate, slot.slotTime, slot.doctorId, slot.durationMins)
              }
              onCheckIn={(booking) => void handleCheckIn(booking)}
              onReschedule={(booking) => {
                setRescheduleError(null);
                setRescheduleTarget(booking);
              }}
              onStatus={(booking, status) => void handleStatusUpdate(booking.id, status)}
            />
          )}
          {(statusFilter === 'all' || statusFilter === 'missed') && (
            <MissedBookingsSection
              bookings={missedBookings}
              busyId={busyBookingId}
              onReschedule={(booking) => {
                setRescheduleError(null);
                setRescheduleTarget(booking);
              }}
              onReopen={(booking) => void handleStatusUpdate(booking.id, 'booked')}
            />
          )}
        </div>
      );
    })
  );

  if (frontDeskOnly) {
    return (
      <section
        data-dock-page="appointments"
        className="flex-1 bg-white p-5 font-soma text-soma-md text-soma-ink"
      >
        <h1 className="font-soma-head text-soma-title">My appointment hours</h1>
        <p className="mt-2">
          Set the days and times patients can book you, in each clinic you work in.
        </p>
        <p className="text-soma-muted">The front desk books and changes appointments.</p>
        <FilledButton className="my-4" onClick={() => setHoursOpen(true)}>
          Set my hours
        </FilledButton>
        {hoursSavedFor && <MessageLine lead={`Hours saved for ${hoursSavedFor}.`} />}
        {hoursOpen && (
          <HoursDialog
            initialDoctorId=""
            onClose={() => setHoursOpen(false)}
            onSaved={(name) => {
              setHoursOpen(false);
              setHoursSavedFor(name);
            }}
          />
        )}
        <a
          href="/consult"
          className="inline-flex min-h-[44px] items-center font-semibold text-soma-pen underline-offset-4 hover:underline"
        >
          Back to the consultation
        </a>
      </section>
    );
  }

  return (
    <section
      data-dock-page="appointments"
      className="flex flex-1 flex-wrap items-stretch bg-white font-soma text-soma-md text-soma-ink"
    >
      <div className="min-w-0 flex-[999_1_34rem] p-3 sm:p-5">
        <OfflineMessage offline={offline} className="mb-4" />
        <div className="mb-3 flex flex-wrap items-center gap-x-6 gap-y-2">
          <div className="mr-auto min-w-0">
            <h1 className="font-soma-head text-soma-title">{formatReadableDate(selectedDate)}</h1>
            <p className="text-soma-sm text-soma-muted">
              {clinic?.name ? `${headingDoctor}, ${clinic.name}` : headingDoctor}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 print:hidden">
            <WordAction aria-label="Previous date" onClick={() => shiftDate(-1)}>
              Prev
            </WordAction>
            <WordAction onClick={() => changeDate(todayIst())}>Today</WordAction>
            <WordAction aria-label="Next date" onClick={() => shiftDate(1)}>
              Next
            </WordAction>
          </div>
          {doctors.length > 1 && (
            <SelectField
              label="Filter by doctor"
              value={selectedDoctorId}
              onChange={(e) => {
                setSelectedDoctorId(e.target.value);
                if (e.target.value) setDrawerDoctorId(e.target.value);
              }}
              className="print:hidden"
            >
              <option value="">All doctors</option>
              {doctors.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </SelectField>
          )}
          <Field
            label="Schedule date"
            type="date"
            value={selectedDate}
            onChange={(e) => {
              if (e.target.value) changeDate(e.target.value);
            }}
            className="print:hidden"
          />
          <WordAction className="print:hidden" onClick={() => window.print()}>
            Print schedule
          </WordAction>
          {canEditHours && (
            <WordAction className="print:hidden" onClick={() => setHoursOpen(true)}>
              Appointment hours
            </WordAction>
          )}
          {bookingLinkUrl && (
            <div className="flex flex-wrap gap-x-4 print:hidden">
              <WordAction onClick={() => setShareOpen(true)}>Website and sharing</WordAction>
              <WordAction onClick={() => void copyBookingLink()}>Copy booking link</WordAction>
              <a href={bookingLinkUrl} target="_blank" rel="noreferrer" className={linkWord}>
                Open booking page
              </a>
            </div>
          )}
        </div>

        <dl
          aria-label="Schedule summary"
          className="mb-4 flex flex-wrap gap-x-6 gap-y-1 bg-soma-wash px-4 py-2 text-soma-sm tabular-nums"
        >
          <div>
            <dt className="inline text-soma-muted">Booked </dt>
            <dd className="inline font-semibold">{summary.booked}</dd>
          </div>
          <div>
            <dt className="inline text-soma-muted">Checked in </dt>
            <dd className="inline font-semibold">{summary.checkedIn}</dd>
          </div>
          <div>
            <dt className="inline text-soma-muted">Completed </dt>
            <dd className="inline font-semibold">{summary.completed}</dd>
          </div>
          <div>
            <dt className="inline text-soma-muted">Free </dt>
            <dd className="inline font-semibold">{summary.free}</dd>
          </div>
          {summary.missed > 0 && (
            <div>
              <dt className="inline text-soma-muted">No-show / Cancelled </dt>
              <dd className="inline font-semibold">{summary.missed}</dd>
            </div>
          )}
        </dl>

        {copied && (
          <MessageLine
            lead={copied === 'yes' ? 'Booking link copied.' : 'Could not copy the link.'}
            className="mb-3 print:hidden"
          >
            {copied === 'failed' && 'Press Open booking page and copy its address.'}
          </MessageLine>
        )}
        {hoursSavedFor && (
          <MessageLine lead={`Hours saved for ${hoursSavedFor}.`} className="mb-3 print:hidden" />
        )}
        {loadFailed && !loading && (
          <MessageLine tone="danger" lead="Could not load the schedule." className="mb-3">
            <WordAction onClick={() => void loadSchedule()}>Try again</WordAction>
          </MessageLine>
        )}

        {view === 'day' && (
          <div className="mb-3 flex flex-wrap items-end gap-x-6 gap-y-2 print:hidden">
            <Field
              label="Search schedule"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Patient name, phone, or reason"
              className="w-full sm:w-64"
            />
            <Choice<StatusFilter>
              label="Filter"
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { value: 'all', label: 'All' },
                { value: 'free', label: 'Free slots' },
                { value: 'booked', label: 'Booked' },
                { value: 'checked_in', label: 'Checked in' },
                { value: 'completed', label: 'Completed' },
                { value: 'missed', label: 'Cancelled or missed' },
              ]}
            />
          </div>
        )}

        <Tabs<'day' | 'week'>
          label="Schedule view"
          value={view}
          onChange={setView}
          tabs={[
            { id: 'day', label: 'Day', content: schedule },
            { id: 'week', label: 'Week', content: schedule },
          ]}
        />
      </div>

      {hoursOpen && (
        <HoursDialog
          initialDoctorId={selectedDoctorId || doctors[0]?.id || ''}
          onClose={() => setHoursOpen(false)}
          onSaved={(name) => {
            setHoursOpen(false);
            setHoursSavedFor(name);
            void loadSchedule();
          }}
        />
      )}

      {shareOpen && clinic?.slug && publicOrigin && (
        <WebsiteEmbedDialog
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          clinicName={clinic.name || 'Clinic'}
          clinicSlug={clinic.slug}
          publicOrigin={publicOrigin}
          doctors={doctors}
        />
      )}

      {rescheduleTarget && (
        <RescheduleDialog
          booking={rescheduleTarget}
          doctors={doctors}
          saving={rescheduleBusy}
          error={rescheduleError}
          onClose={() => setRescheduleTarget(null)}
          onSave={(patch) => void handleRescheduleSave(patch)}
        />
      )}

      <aside className="min-w-0 flex-[1_1_18rem] bg-soma-wash p-3 sm:p-5 print:hidden">
        <h2 className="font-soma-head text-soma-title">New appointment</h2>
        <form onSubmit={(e) => void handleCreateBooking(e)} className="mt-3 flex flex-col gap-3">
          <div className="min-w-0">
            <Field
              label="Find existing patient"
              type="search"
              autoComplete="off"
              value={patientLookup}
              onChange={(e) => setPatientLookup(e.target.value)}
              placeholder="Search by name or phone"
            />
            {lookupHits.length > 0 && (
              <ul
                aria-label="Matching patients"
                className="mt-1 flex flex-col border-b border-soma-row bg-white"
              >
                {lookupHits.map((hit) => (
                  <li key={hit.id} className="border-t border-soma-row">
                    <button
                      type="button"
                      onClick={() => applyPatientHit(hit)}
                      className="flex w-full items-baseline justify-between gap-2 px-3 py-2 text-left text-soma-sm hover:bg-soma-wash focus-visible:outline focus-visible:outline-2 focus-visible:outline-soma-pen"
                    >
                      <strong className="font-semibold">{hit.full_name}</strong>
                      <span className="text-soma-muted tabular-nums">{hit.phone}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <Field
            label="Phone"
            type="tel"
            autoComplete="off"
            value={patientPhone}
            onChange={(e) => setPatientPhone(e.target.value)}
          />
          <Field
            label="Name"
            autoComplete="off"
            value={patientName}
            onChange={(e) => setPatientName(e.target.value)}
          />
          <div className="flex flex-wrap gap-3">
            <Field
              label="Date"
              type="date"
              value={slotDate}
              onChange={(e) => setSlotDate(e.target.value)}
              className="flex-1"
            />
            <Field
              label="Time"
              type="time"
              value={slotTime}
              onChange={(e) => setSlotTime(e.target.value)}
              className="flex-1"
            />
          </div>
          <div className="flex flex-wrap gap-3">
            {doctors.length > 0 && (
              <SelectField
                label="Doctor"
                value={drawerDoctorId}
                onChange={(e) => setDrawerDoctorId(e.target.value)}
                className="flex-[2]"
              >
                {doctors.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </SelectField>
            )}
            <SelectField
              label="Duration"
              value={String(durationMins)}
              onChange={(e) => setDurationMins(Number(e.target.value))}
              className="flex-1"
            >
              {[...new Set([...DURATION_OPTIONS, durationMins])]
                .sort((a, b) => a - b)
                .map((m) => (
                  <option key={m} value={m}>
                    {m} min
                  </option>
                ))}
            </SelectField>
          </div>
          <Field
            label="Reason, if known"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <p className="text-soma-sm text-soma-muted tabular-nums">
            Slot: {formatTime12h(slotTime)}, {formatShortDay(slotDate)} · {durationMins} min
          </p>
          {feedback && (
            <MessageLine tone={feedback.kind === 'ok' ? 'info' : 'danger'} lead={feedback.text}>
              {feedback.whatsappUrl && (
                <a
                  href={feedback.whatsappUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={linkWord}
                >
                  Open WhatsApp Confirmation
                </a>
              )}
            </MessageLine>
          )}
          <FilledButton type="submit" busy={submitting} busyLabel="Booking">
            Book
          </FilledButton>
        </form>
      </aside>
    </section>
  );
}
