import {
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
  updateBooking,
  type AppointmentBooking,
  type AppointmentDoctor,
  type AppointmentSlot,
  type ClinicSummary,
  type ScheduleDay,
} from './api-client';
import { HoursDialog } from './HoursDialog';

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

function statusWord(booking: AppointmentBooking): string {
  switch (booking.status) {
    case 'checked_in':
      return 'Checked in';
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
  showDoctor,
  busyId,
  openId,
  onToggleMore,
  onBook,
  onCheckIn,
  onCancel,
}: {
  day: ScheduleDay;
  /** Several doctors are on the list, so each row says whose it is. */
  showDoctor: boolean;
  busyId: string | null;
  openId: string | null;
  onToggleMore: (id: string) => void;
  onBook: (slot: AppointmentSlot) => void;
  onCheckIn: (booking: AppointmentBooking) => void;
  onCancel: (booking: AppointmentBooking) => void;
}) {
  return (
    <Table<AppointmentSlot>
      caption={`Appointments on ${formatShortDay(day.date)}`}
      minWidth={320}
      rows={day.slots}
      rowKey={(slot) => `${slot.slotDate}-${slot.slotTime}-${slot.doctorId ?? 'any'}`}
      columns={[
        {
          id: 'time',
          header: 'Time',
          cell: (slot) => <span className="whitespace-nowrap">{slot.slotTimeLabel}</span>,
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
                <span className="block text-soma-sm">{statusWord(booking)}</span>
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
              <div className="flex flex-wrap items-center justify-end gap-x-4">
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
                    {booking.status === 'booked' && (
                      <WordAction
                        disabled={busy}
                        aria-label={`Cancel appointment for ${booking.patientName}`}
                        onClick={() => onCancel(booking)}
                      >
                        Cancel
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

function WeekTable({
  days,
  onOpenDay,
}: {
  days: readonly ScheduleDay[];
  onOpenDay: (date: string) => void;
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
          cell: (day) =>
            day.slots.filter(
              (s) =>
                s.booking && s.booking.status !== 'cancelled' && s.booking.status !== 'no_show',
            ).length,
        },
        {
          id: 'free',
          header: 'Free',
          cell: (day) => day.slots.filter((s) => !s.booking).length,
        },
        {
          id: 'first',
          header: 'First free slot',
          cell: (day) =>
            day.slots.find((s) => !s.booking)?.slotTimeLabel ??
            (day.slots.length === 0 ? 'No slots' : 'Full'),
        },
      ]}
    />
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
  const [hoursSavedFor, setHoursSavedFor] = useState<string | null>(null);
  const [clinic, setClinic] = useState<ClinicSummary | null>(null);
  const [loading, setLoading] = useState(true);

  // Right-side New Appointment drawer state (matches Stitch a7 65/35 layout).
  const [patientName, setPatientName] = useState('');
  const [patientPhone, setPatientPhone] = useState('');
  const [slotDate, setSlotDate] = useState<string>(() => todayIst());
  const [slotTime, setSlotTime] = useState('10:30');
  const [drawerDoctorId, setDrawerDoctorId] = useState<string>('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [busyBookingId, setBusyBookingId] = useState<string | null>(null);
  const [openBookingId, setOpenBookingId] = useState<string | null>(null);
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
      setDrawerDoctorId((current) => current || data.doctors[0]?.id || '');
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

  const headingDoctor = useMemo(() => {
    if (selectedDoctorId) {
      return doctors.find((d) => d.id === selectedDoctorId)?.name ?? 'Clinic Schedule';
    }
    if (doctors.length > 1) return 'All doctors';
    return doctors[0]?.name ?? 'Clinic Schedule';
  }, [doctors, selectedDoctorId]);

  const bookingLinkUrl =
    clinic?.slug && publicOrigin ? `${publicOrigin}/p/book/${clinic.slug}` : null;

  function pickAvailableSlot(date: string, time: string, doctorId: string | null) {
    setSlotDate(date);
    setSlotTime(time);
    if (doctorId) setDrawerDoctorId(doctorId);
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

    setSubmitting(true);
    setFeedback(null);
    try {
      const created = await createBooking({
        patientName: resolvedName || 'Walk-in Patient',
        patientPhone: resolvedPhone,
        doctorId: drawerDoctorId || null,
        slotDate,
        slotTime,
        reason: reason.trim() || null,
      });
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

  async function handleStatusUpdate(bookingId: string, status: 'cancelled' | 'no_show') {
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

  const noSlots = days.length === 0 || days.every((d) => d.slots.length === 0);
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
    />
  ) : (
    days.map((day) => (
      <SlotTable
        key={day.date}
        day={day}
        showDoctor={doctors.length > 1 && !selectedDoctorId}
        busyId={busyBookingId}
        openId={openBookingId}
        onToggleMore={(id) => setOpenBookingId((current) => (current === id ? null : id))}
        onBook={(slot) => pickAvailableSlot(slot.slotDate, slot.slotTime, slot.doctorId)}
        onCheckIn={(booking) => void handleCheckIn(booking)}
        onCancel={(booking) => void handleStatusUpdate(booking.id, 'cancelled')}
      />
    ))
  );

  if (frontDeskOnly) {
    return (
      <section
        data-dock-page="appointments"
        className="flex-1 bg-white p-5 font-soma text-soma-md text-soma-ink"
      >
        <p className="text-soma-lg">The front desk books and changes appointments.</p>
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
        <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-1">
          <div className="mr-auto min-w-0">
            <h1 className="font-soma-head text-soma-title">{formatReadableDate(selectedDate)}</h1>
            <p className="text-soma-sm text-soma-muted">
              {clinic?.name ? `${headingDoctor}, ${clinic.name}` : headingDoctor}
            </p>
          </div>
          {doctors.length > 1 && (
            <SelectField
              label="Filter by doctor"
              value={selectedDoctorId}
              onChange={(e) => setSelectedDoctorId(e.target.value)}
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
          />
          {canEditHours && (
            <WordAction onClick={() => setHoursOpen(true)}>Appointment hours</WordAction>
          )}
          {bookingLinkUrl && (
            <div className="flex flex-wrap gap-x-4">
              <WordAction onClick={() => void copyBookingLink()}>Copy booking link</WordAction>
              <a href={bookingLinkUrl} target="_blank" rel="noreferrer" className={linkWord}>
                Public Booking Link
              </a>
            </div>
          )}
        </div>
        {copied && (
          <MessageLine
            lead={copied === 'yes' ? 'Booking link copied.' : 'Could not copy the link.'}
            className="mb-3"
          >
            {copied === 'failed' && 'Open the Public Booking Link and copy its address.'}
          </MessageLine>
        )}
        {hoursSavedFor && (
          <MessageLine lead={`Hours saved for ${hoursSavedFor}.`} className="mb-3" />
        )}
        {loadFailed && !loading && (
          <MessageLine tone="danger" lead="Could not load the schedule." className="mb-3">
            <WordAction onClick={() => void loadSchedule()}>Try again</WordAction>
          </MessageLine>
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

      <aside className="min-w-0 flex-[1_1_18rem] bg-soma-wash p-3 sm:p-5">
        <h2 className="font-soma-head text-soma-title">New appointment</h2>
        <form onSubmit={(e) => void handleCreateBooking(e)} className="mt-3 flex flex-col gap-3">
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
          {doctors.length > 0 && (
            <SelectField
              label="Doctor"
              value={drawerDoctorId}
              onChange={(e) => setDrawerDoctorId(e.target.value)}
            >
              {doctors.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </SelectField>
          )}
          <Field
            label="Reason, if known"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <p className="text-soma-sm text-soma-muted tabular-nums">
            Slot: {formatTime12h(slotTime)}, {formatShortDay(slotDate)}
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
