import { CheckCircle2 } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  formatBookingDateChip,
  formatClinicNameFromBookSlug,
  getTodayIstIso,
  isValidWhatsAppMobile,
  type PublicBookingConfirmation,
  type PublicBookingMeta,
} from './format';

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
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<PublicBookingConfirmation | null>(
    initialConfirmation ?? null,
  );

  const todayIso = useMemo(() => getTodayIstIso(), []);
  const clinicDisplayName = meta?.clinic.name ?? formatClinicNameFromBookSlug(slug);
  const primaryDoctor = meta?.doctors[0] ?? null;

  useEffect(() => {
    if (initialMeta) return;
    let active = true;
    void (async () => {
      try {
        const res = await fetch(`/api/public/book/${encodeURIComponent(slug)}/info`);
        if (!active) return;
        if (!res.ok) {
          setUnavailable(true);
          return;
        }
        const body = (await res.json()) as PublicBookingMeta;
        setMeta(body);
        const firstDay = body.days[0] ?? '';
        setSelectedDate(firstDay);
        const firstSlot = body.slots.find((s) => s.slotDate === firstDay);
        if (firstSlot) {
          setSelectedSlotKey(
            `${firstSlot.slotDate}|${firstSlot.slotTime}|${firstSlot.doctorId ?? ''}`,
          );
        }
      } catch {
        setUnavailable(true);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [slug, initialMeta]);

  const visibleDays = useMemo(() => (meta?.days ?? []).slice(0, 7), [meta]);
  const slotsForDate = useMemo(
    () => (meta?.slots ?? []).filter((s) => s.slotDate === selectedDate),
    [meta, selectedDate],
  );
  const activeSlot = useMemo(
    () =>
      slotsForDate.find(
        (s) => `${s.slotDate}|${s.slotTime}|${s.doctorId ?? ''}` === selectedSlotKey,
      ) ?? null,
    [slotsForDate, selectedSlotKey],
  );

  function handleSelectDate(day: string) {
    setSelectedDate(day);
    setError(null);
    const firstSlot = (meta?.slots ?? []).find((s) => s.slotDate === day);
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
    <div className="min-h-screen bg-light-background text-light-on-background font-body flex flex-col max-w-[390px] mx-auto sm:border-x sm:border-light-outline-variant">
      <header className="h-[52px] bg-light-surface border-b border-light-outline-variant px-gutter-lg flex items-center justify-between gap-gutter-sm sticky top-0 z-20">
        <span className="font-title text-title-md text-light-on-surface truncate">
          {clinicDisplayName}
        </span>
        <nav
          aria-label="Booking and privacy"
          className="inline-flex rounded bg-light-surface-container p-gutter-xs shrink-0"
        >
          <span
            aria-current="page"
            className="px-gutter-sm py-gutter-xs rounded-sm bg-light-surface font-label text-label-sm text-light-on-surface"
          >
            Book
          </span>
          <a
            href={`/p/privacy/${encodeURIComponent(slug)}`}
            className="px-gutter-sm py-gutter-xs rounded-sm font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface"
          >
            Privacy
          </a>
        </nav>
      </header>

      {unavailable ? (
        <main className="flex-1 p-gutter-xl flex flex-col items-center justify-center text-center gap-gutter-md">
          <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col gap-gutter-sm">
            <h1 className="font-headline text-headline-md text-light-on-surface">
              Online Booking Unavailable
            </h1>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Please contact the clinic reception desk to schedule an appointment.
            </p>
          </div>
        </main>
      ) : confirmation ? (
        <main
          id="booking-confirmation"
          className="flex-1 p-gutter-xl flex flex-col items-center justify-center text-center gap-gutter-lg"
        >
          <div className="w-12 h-12 rounded-full bg-safety-green-bg text-on-safety-green-bg flex items-center justify-center">
            <CheckCircle2 className="w-6 h-6" aria-hidden="true" />
          </div>
          <div className="w-full bg-light-surface border-2 border-light-primary rounded-xl p-gutter-xl flex flex-col gap-gutter-sm">
            <span className="font-label text-label-sm text-safety-green">
              Appointment Confirmed
            </span>
            <h1 className="font-headline text-headline-md text-light-on-surface">
              {confirmation.clinicName}
            </h1>
            <p className="font-body text-body-md text-light-on-surface">
              {confirmation.doctorName}
            </p>
            <p className="font-mono text-title-md font-semibold text-light-primary tabular-nums">
              {`${formatBookingDateChip(confirmation.slotDate, todayIso)} · ${confirmation.slotTimeLabel}`}
            </p>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Please arrive 10 minutes before your slot for quick check-in at reception.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setConfirmation(null);
              setError(null);
            }}
            className="min-h-[44px] px-gutter-md font-label text-label-sm text-light-primary hover:underline"
          >
            Book another slot
          </button>
        </main>
      ) : (
        <main id="p-book" className="flex-1 p-gutter-lg flex flex-col gap-gutter-lg">
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="flex-1 flex flex-col gap-gutter-lg"
          >
            <div>
              <h1 className="font-headline text-headline-md text-light-on-surface">
                Book Appointment
              </h1>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                {primaryDoctor
                  ? primaryDoctor.specialty
                    ? `${primaryDoctor.name} · ${primaryDoctor.specialty}`
                    : primaryDoctor.name
                  : clinicDisplayName}
              </p>
            </div>

            {loading ? (
              <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg font-body text-body-sm text-light-on-surface-variant">
                Loading open slots…
              </div>
            ) : visibleDays.length === 0 ? (
              <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-lg font-body text-body-sm text-light-on-surface-variant">
                No open appointment slots in the next 7 days.
              </div>
            ) : (
              <>
                <div className="flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    1. Choose Date
                  </span>
                  <div className="grid grid-cols-3 gap-gutter-sm tabular-nums">
                    {visibleDays.slice(0, 6).map((day) => {
                      const active = day === selectedDate;
                      return (
                        <button
                          key={day}
                          type="button"
                          aria-pressed={active}
                          onClick={() => handleSelectDate(day)}
                          className={`min-h-[44px] px-gutter-xs rounded font-label text-label-sm transition-colors duration-state-change ${
                            active
                              ? 'bg-light-primary text-light-on-primary'
                              : 'bg-light-surface border border-light-outline-variant text-light-on-surface'
                          }`}
                        >
                          {formatBookingDateChip(day, todayIso)}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    2. Choose Time Slot
                  </span>
                  <div className="grid grid-cols-3 gap-gutter-sm tabular-nums">
                    {slotsForDate.map((slot) => {
                      const slotKey = `${slot.slotDate}|${slot.slotTime}|${slot.doctorId ?? ''}`;
                      const active = slotKey === selectedSlotKey;
                      return (
                        <button
                          key={slotKey}
                          type="button"
                          aria-pressed={active}
                          onClick={() => {
                            setSelectedSlotKey(slotKey);
                            setError(null);
                          }}
                          className={`min-h-[44px] rounded font-label text-label-sm transition-colors duration-state-change ${
                            active
                              ? 'bg-light-primary-container text-light-on-primary-container border border-light-primary'
                              : 'bg-light-surface border border-light-outline-variant text-light-on-surface'
                          }`}
                        >
                          {slot.slotTimeLabel}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            <div className="flex flex-col gap-gutter-sm">
              <label className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  3. Your WhatsApp Number
                </span>
                <input
                  type="tel"
                  inputMode="tel"
                  value={phone}
                  onChange={(e) => {
                    setPhone(e.target.value);
                    setError(null);
                  }}
                  placeholder="+91 98..."
                  className="min-h-[44px] px-gutter-md rounded border border-light-outline-variant bg-light-surface font-body text-body-md tabular-nums"
                />
              </label>

              <label className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Name (Optional)
                </span>
                <input
                  type="text"
                  value={patientName}
                  onChange={(e) => setPatientName(e.target.value)}
                  placeholder="e.g. Ramesh Verma"
                  className="min-h-[44px] px-gutter-md rounded border border-light-outline-variant bg-light-surface font-body text-body-md"
                />
              </label>
            </div>

            {error && (
              <p
                role="alert"
                className="px-gutter-md py-gutter-sm rounded bg-safety-red-bg text-on-safety-red-bg font-body text-body-sm"
              >
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting || !activeSlot}
              className="mt-auto min-h-[48px] w-full rounded bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover disabled:opacity-50 font-label text-label-lg transition-colors duration-state-change"
            >
              {submitting ? 'Confirming…' : 'Confirm Booking'}
            </button>
          </form>
        </main>
      )}
    </div>
  );
}
