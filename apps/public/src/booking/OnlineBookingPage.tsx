import { Choice, Field, FilledButton, MessageLine, SkeletonRows, WordAction } from '@clinic-os/ui';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  formatBookingDateChip,
  formatClinicNameFromBookSlug,
  getTodayIstIso,
  isValidWhatsAppMobile,
  type PublicBookingConfirmation,
  type PublicBookingMeta,
} from './format';
import { ClinicBand, LINK, Offline, PAGE, TITLE, Word } from '../shared/ui';

export interface OnlineBookingPageProps {
  slug: string;
  /** Optional preloaded booking metadata for SSR / unit tests. */
  initialMeta?: PublicBookingMeta;
  /** Optional preloaded confirmation card for SSR / unit tests. */
  initialConfirmation?: PublicBookingConfirmation;
}

export function OnlineBookingPage({
  slug,
  initialMeta,
  initialConfirmation,
}: OnlineBookingPageProps) {
  const [meta, setMeta] = useState<PublicBookingMeta | null>(initialMeta ?? null);
  const [loading, setLoading] = useState(!initialMeta);
  const [unavailable, setUnavailable] = useState(false);

  const [selectedDoctorKey, setSelectedDoctorKey] = useState<string>('all');
  const [selectedDate, setSelectedDate] = useState<string>(initialMeta?.days[0] ?? '');
  const [selectedSlotKey, setSelectedSlotKey] = useState<string>(() => {
    const firstDate = initialMeta?.days[0];
    const firstSlot = initialMeta?.slots.find((s) => s.slotDate === firstDate);
    return firstSlot
      ? `${firstSlot.slotDate}|${firstSlot.slotTime}|${firstSlot.doctorId ?? ''}`
      : '';
  });
  const [phone, setPhone] = useState('');
  const [patientName, setPatientName] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<PublicBookingConfirmation | null>(
    initialConfirmation ?? null,
  );

  const todayIso = useMemo(() => getTodayIstIso(), []);
  const clinicDisplayName = meta?.clinic.name ?? formatClinicNameFromBookSlug(slug);
  const primaryDoctor = meta?.doctors[0] ?? null;
  const multipleDoctors = (meta?.doctors.length ?? 0) > 1;

  const loadMeta = useCallback(
    async (isCancelled: () => boolean = () => false) => {
      setLoading(true);
      try {
        const res = await fetch(`/api/public/book/${encodeURIComponent(slug)}/info`);
        if (isCancelled()) return;
        if (!res.ok) {
          setUnavailable(true);
          return;
        }
        const body = (await res.json()) as PublicBookingMeta;
        if (isCancelled()) return;
        setMeta(body);
        const firstDay = body.days[0] ?? '';
        setSelectedDate(firstDay);
        const firstSlot = body.slots.find((s) => s.slotDate === firstDay);
        setSelectedSlotKey(
          firstSlot
            ? `${firstSlot.slotDate}|${firstSlot.slotTime}|${firstSlot.doctorId ?? ''}`
            : '',
        );
      } catch {
        if (!isCancelled()) setUnavailable(true);
      } finally {
        if (!isCancelled()) setLoading(false);
      }
    },
    [slug],
  );

  useEffect(() => {
    if (initialMeta) return;
    let active = true;
    void loadMeta(() => !active);
    return () => {
      active = false;
    };
  }, [initialMeta, loadMeta]);

  const visibleDays = useMemo(() => (meta?.days ?? []).slice(0, 7), [meta]);
  const slotsForDate = useMemo(
    () =>
      (meta?.slots ?? []).filter(
        (s) =>
          s.slotDate === selectedDate &&
          (selectedDoctorKey === 'all' || (s.doctorId ?? s.doctorName) === selectedDoctorKey),
      ),
    [meta, selectedDate, selectedDoctorKey],
  );
  const activeSlot = useMemo(
    () =>
      slotsForDate.find(
        (s) => `${s.slotDate}|${s.slotTime}|${s.doctorId ?? ''}` === selectedSlotKey,
      ) ?? null,
    [slotsForDate, selectedSlotKey],
  );

  function handleSelectDoctor(docKey: string) {
    setSelectedDoctorKey(docKey);
    setError(null);
    const firstSlot = (meta?.slots ?? []).find(
      (s) =>
        s.slotDate === selectedDate &&
        (docKey === 'all' || (s.doctorId ?? s.doctorName) === docKey),
    );
    setSelectedSlotKey(
      firstSlot ? `${firstSlot.slotDate}|${firstSlot.slotTime}|${firstSlot.doctorId ?? ''}` : '',
    );
  }

  function handleSelectDate(day: string) {
    setSelectedDate(day);
    setError(null);
    const firstSlot = (meta?.slots ?? []).find(
      (s) =>
        s.slotDate === day &&
        (selectedDoctorKey === 'all' || (s.doctorId ?? s.doctorName) === selectedDoctorKey),
    );
    setSelectedSlotKey(
      firstSlot ? `${firstSlot.slotDate}|${firstSlot.slotTime}|${firstSlot.doctorId ?? ''}` : '',
    );
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!activeSlot) {
      setError('Please choose an available date and time slot.');
      return;
    }
    if (!isValidWhatsAppMobile(phone)) {
      setError('Enter a valid 10-digit WhatsApp mobile number.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/public/book/${encodeURIComponent(slug)}/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          doctorId: activeSlot.doctorId,
          slotDate: activeSlot.slotDate,
          slotTime: activeSlot.slotTime,
          patientPhone: phone.trim(),
          patientName: patientName.trim() || 'Patient',
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        setError(errBody.error ?? 'Could not confirm booking. Please try again.');
        return;
      }
      const confirmed = (await res.json()) as PublicBookingConfirmation;
      setConfirmation(confirmed);
    } catch {
      setError('Network error. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className={PAGE}>
      <ClinicBand name={clinicDisplayName}>
        <nav aria-label="Booking and privacy" className="flex shrink-0 gap-4">
          <span aria-current="page" className="inline-flex items-center font-semibold">
            Book
          </span>
          <a href={`/p/privacy/${encodeURIComponent(slug)}`} className={LINK}>
            Privacy
          </a>
        </nav>
      </ClinicBand>
      <Offline />

      {unavailable ? (
        <main className="flex flex-1 flex-col items-start gap-3 p-5">
          <h1 className={TITLE}>Online Booking Unavailable</h1>
          <p>Please contact the clinic reception desk to schedule an appointment.</p>
          <WordAction onClick={() => window.location.reload()}>Try again</WordAction>
        </main>
      ) : confirmation ? (
        <main id="booking-confirmation" className="soma-in flex flex-1 flex-col gap-4 p-5">
          <p className="font-semibold">Appointment Confirmed</p>
          <div className="bg-soma-band p-5">
            <h1 className={TITLE}>{confirmation.clinicName}</h1>
            <p>{confirmation.doctorName}</p>
            <p className="text-[22px] font-semibold tabular-nums">
              {`${formatBookingDateChip(confirmation.slotDate, todayIso)} · ${confirmation.slotTimeLabel}`}
            </p>
          </div>
          <p>Please arrive 10 minutes before your slot for quick check-in at reception.</p>
          <WordAction
            className="self-start"
            onClick={() => {
              setConfirmation(null);
              setError(null);
              setSelectedSlotKey('');
              void loadMeta();
            }}
          >
            Book another slot
          </WordAction>
        </main>
      ) : (
        <main id="p-book" className="flex-1 p-5">
          <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
            <div>
              <h1 className={TITLE}>Book Appointment</h1>
              <p className="text-soma-muted">
                {primaryDoctor
                  ? primaryDoctor.specialty
                    ? `${primaryDoctor.name} · ${primaryDoctor.specialty}`
                    : primaryDoctor.name
                  : clinicDisplayName}
              </p>
            </div>

            {loading ? (
              <SkeletonRows rows={3} label="Loading open slots…" />
            ) : visibleDays.length === 0 ? (
              <p>No open appointment slots in the next 7 days.</p>
            ) : (
              <>
                {multipleDoctors && meta && (
                  <Choice
                    label="Doctor"
                    value={selectedDoctorKey}
                    onChange={handleSelectDoctor}
                    options={[
                      { value: 'all', label: 'Any doctor' },
                      ...meta.doctors.map((d) => ({
                        value: d.id ?? d.name,
                        label: d.name,
                      })),
                    ]}
                  />
                )}
                <div role="group" aria-label="1. Choose Date">
                  <span className="block text-soma-sm text-soma-muted">1. Choose Date</span>
                  <div className="flex flex-wrap gap-x-6 tabular-nums">
                    {visibleDays.slice(0, 6).map((day) => (
                      <Word
                        key={day}
                        on={day === selectedDate}
                        onClick={() => handleSelectDate(day)}
                      >
                        {formatBookingDateChip(day, todayIso)}
                      </Word>
                    ))}
                  </div>
                </div>

                <div role="group" aria-label="2. Choose Time Slot">
                  <span className="block text-soma-sm text-soma-muted">2. Choose Time Slot</span>
                  <div
                    className={
                      multipleDoctors
                        ? 'grid grid-cols-2 justify-items-start gap-x-4 tabular-nums'
                        : 'grid grid-cols-3 justify-items-start gap-x-4 tabular-nums'
                    }
                  >
                    {slotsForDate.map((slot) => {
                      const slotKey = `${slot.slotDate}|${slot.slotTime}|${slot.doctorId ?? ''}`;
                      return (
                        <Word
                          key={slotKey}
                          on={slotKey === selectedSlotKey}
                          onClick={() => {
                            setSelectedSlotKey(slotKey);
                            setError(null);
                          }}
                        >
                          {multipleDoctors
                            ? `${slot.slotTimeLabel} · ${slot.doctorName}`
                            : slot.slotTimeLabel}
                        </Word>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            <Field
              label="3. Your WhatsApp Number"
              type="tel"
              inputMode="tel"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                setError(null);
              }}
              placeholder="+91 98..."
            />
            <Field
              label="Name (Optional)"
              type="text"
              value={patientName}
              onChange={(e) => setPatientName(e.target.value)}
              placeholder="e.g. Ramesh Verma"
            />
            <Field
              label="Reason for visit (Optional)"
              type="text"
              maxLength={240}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Follow-up, fever"
            />

            {error && <MessageLine tone="danger" lead={error} />}

            <FilledButton
              type="submit"
              className="min-h-[52px] w-full"
              busy={submitting}
              busyLabel="Confirming…"
              disabled={!activeSlot}
            >
              Confirm Booking
            </FilledButton>
          </form>
        </main>
      )}
    </div>
  );
}
