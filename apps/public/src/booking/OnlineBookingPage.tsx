import { Choice, Field, FilledButton, MessageLine, SkeletonRows, WordAction } from '@clinic-os/ui';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  clinicPlace,
  formatBookingDateChip,
  formatClinicNameFromBookSlug,
  getTodayIstIso,
  isValidWhatsAppMobile,
  type PublicBookingClinic,
  type PublicBookingConfirmation,
  type PublicBookingMeta,
} from './format';
import { buildBookingIcs } from './ics';
import { ClinicBand, LINK, Offline, PAGE, TITLE, Word } from '../shared/ui';

type VisitType = 'new' | 'follow_up';

export interface OnlineBookingPageProps {
  slug: string;
  /** Compact frameless mode for embedding in clinic websites via /p/embed/book/:slug. */
  embedded?: boolean;
  /** Optional preloaded booking metadata for SSR / unit tests. */
  initialMeta?: PublicBookingMeta;
  /** Optional preloaded confirmation card for SSR / unit tests. */
  initialConfirmation?: PublicBookingConfirmation;
}

function readDoctorQueryParam(): string | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get('doctor')?.trim();
  return raw || null;
}

function resolveDoctorKey(meta: PublicBookingMeta, requestedId: string | null): string {
  if (!requestedId) return 'all';
  const match = meta.doctors.find((d) => d.id === requestedId);
  return match ? (match.id ?? match.name) : 'all';
}

/** The clinics to offer. A link for one doctor offers only the clinics that doctor works in. */
function clinicsToOffer(meta: PublicBookingMeta): PublicBookingClinic[] {
  const all = meta.clinics ?? [];
  const doctor = readDoctorQueryParam();
  const forOneDoctor = doctor !== null && meta.doctors.some((d) => d.id === doctor);
  const list = forOneDoctor ? all.filter((c) => c.doctorIds.includes(doctor)) : all;
  return list.length > 1 ? list : [];
}

export function OnlineBookingPage({
  slug,
  embedded = false,
  initialMeta,
  initialConfirmation,
}: OnlineBookingPageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [meta, setMeta] = useState<PublicBookingMeta | null>(initialMeta ?? null);
  /** Kept from the first answer, so the choice stays the same whichever clinic is chosen. */
  const [clinics, setClinics] = useState<PublicBookingClinic[]>(() =>
    initialMeta ? clinicsToOffer(initialMeta) : [],
  );
  /** The clinic being opened after a tap, until its times are here. */
  const [openingSlug, setOpeningSlug] = useState<string | null>(null);
  const latestTap = useRef(0);
  const [loading, setLoading] = useState(!initialMeta);
  const [unavailable, setUnavailable] = useState(false);

  const [selectedDoctorKey, setSelectedDoctorKey] = useState<string>(() =>
    initialMeta ? resolveDoctorKey(initialMeta, readDoctorQueryParam()) : 'all',
  );
  const [selectedDate, setSelectedDate] = useState<string>(initialMeta?.days[0] ?? '');
  const [selectedSlotKey, setSelectedSlotKey] = useState<string>(() => {
    const firstDate = initialMeta?.days[0];
    const docKey = initialMeta ? resolveDoctorKey(initialMeta, readDoctorQueryParam()) : 'all';
    const firstSlot = initialMeta?.slots.find(
      (s) =>
        s.slotDate === firstDate && (docKey === 'all' || (s.doctorId ?? s.doctorName) === docKey),
    );
    return firstSlot
      ? `${firstSlot.slotDate}|${firstSlot.slotTime}|${firstSlot.doctorId ?? ''}`
      : '';
  });
  const [phone, setPhone] = useState('');
  const [patientName, setPatientName] = useState('');
  const [visitType, setVisitType] = useState<VisitType>('new');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<PublicBookingConfirmation | null>(
    initialConfirmation ?? null,
  );

  const todayIso = useMemo(() => getTodayIstIso(), []);
  const clinicDisplayName = meta?.clinic.name ?? formatClinicNameFromBookSlug(slug);
  const bookSlug = meta?.clinic.slug ?? slug;
  const chosenClinic = clinics.find((c) => c.slug === (openingSlug ?? bookSlug)) ?? null;
  const multipleDoctors = (meta?.doctors.length ?? 0) > 1;
  /** The one doctor this booking is with. null: several, and none is chosen yet. */
  const primaryDoctor =
    (multipleDoctors
      ? meta?.doctors.find((d) => (d.id ?? d.name) === selectedDoctorKey)
      : meta?.doctors[0]) ?? null;

  const showMeta = useCallback((body: PublicBookingMeta, wantedDoctor: string | null) => {
    setMeta(body);
    const docKey = resolveDoctorKey(body, wantedDoctor);
    setSelectedDoctorKey(docKey);
    const fits = (s: PublicBookingMeta['slots'][number]) =>
      docKey === 'all' || (s.doctorId ?? s.doctorName) === docKey;
    // The first day this doctor sits here, not the first day anyone does.
    const firstSlot = body.slots.find(fits);
    setSelectedDate(firstSlot?.slotDate ?? body.days[0] ?? '');
    setSelectedSlotKey(
      firstSlot ? `${firstSlot.slotDate}|${firstSlot.slotTime}|${firstSlot.doctorId ?? ''}` : '',
    );
  }, []);

  const loadMeta = useCallback(
    async (fromSlug: string, isCancelled: () => boolean = () => false) => {
      setLoading(true);
      try {
        const res = await fetch(`/api/public/book/${encodeURIComponent(fromSlug)}/info`);
        if (isCancelled()) return;
        if (!res.ok) {
          setUnavailable(true);
          return;
        }
        const body = (await res.json()) as PublicBookingMeta;
        if (isCancelled()) return;
        setClinics((current) => (current.length > 0 ? current : clinicsToOffer(body)));
        showMeta(body, readDoctorQueryParam());
      } catch {
        if (!isCancelled()) setUnavailable(true);
      } finally {
        if (!isCancelled()) setLoading(false);
      }
    },
    [showMeta],
  );

  useEffect(() => {
    if (initialMeta) return;
    let active = true;
    void loadMeta(slug, () => !active);
    return () => {
      active = false;
    };
  }, [initialMeta, loadMeta, slug]);

  useEffect(() => {
    if (!embedded || typeof window === 'undefined' || window.parent === window) return;
    const el = containerRef.current;
    if (!el) return;
    const sendHeight = () => {
      window.parent.postMessage(
        { type: 'soma:booking:resize', height: Math.ceil(el.getBoundingClientRect().height) },
        '*',
      );
    };
    sendHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(sendHeight);
    observer.observe(el);
    return () => observer.disconnect();
  }, [embedded, loading, confirmation, unavailable]);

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

  async function handleSelectClinic(nextSlug: string) {
    if (nextSlug === (openingSlug ?? bookSlug)) return;
    const tap = ++latestTap.current;
    setError(null);
    if (nextSlug === bookSlug) {
      setOpeningSlug(null);
      return;
    }
    setOpeningSlug(nextSlug);
    try {
      const res = await fetch(`/api/public/book/${encodeURIComponent(nextSlug)}/info`);
      if (!res.ok) throw new Error('not available');
      const body = (await res.json()) as PublicBookingMeta;
      if (tap !== latestTap.current) return;
      // The same doctor at the other clinic, also when they were the only one here.
      showMeta(body, primaryDoctor?.id ?? readDoctorQueryParam());
    } catch {
      // What was typed stays, and so does the clinic that was open.
      if (tap === latestTap.current) setError('Could not open that clinic. Please try again.');
    } finally {
      if (tap === latestTap.current) setOpeningSlug(null);
    }
  }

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
    if (!activeSlot || openingSlug) {
      setError('Please choose an available date and time slot.');
      return;
    }
    if (!isValidWhatsAppMobile(phone)) {
      setError('Enter a valid 10-digit WhatsApp mobile number.');
      return;
    }

    setSubmitting(true);
    setError(null);
    const trimmedReason = reason.trim();
    const combinedReason =
      visitType === 'follow_up'
        ? trimmedReason
          ? `Follow-up: ${trimmedReason}`
          : 'Follow-up'
        : trimmedReason;
    try {
      const res = await fetch(`/api/public/book/${encodeURIComponent(bookSlug)}/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          doctorId: activeSlot.doctorId,
          slotDate: activeSlot.slotDate,
          slotTime: activeSlot.slotTime,
          patientPhone: phone.trim(),
          patientName: patientName.trim() || 'Patient',
          ...(combinedReason ? { reason: combinedReason } : {}),
        }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        setError(errBody.error ?? 'Could not confirm booking. Please try again.');
        return;
      }
      const confirmed = (await res.json()) as PublicBookingConfirmation;
      setConfirmation(confirmed);
      if (embedded && typeof window !== 'undefined' && window.parent !== window) {
        // Zero patient PII posted to host page.
        window.parent.postMessage(
          {
            type: 'soma:booking:confirmed',
            date: confirmed.slotDate,
            time: confirmed.slotTime,
            doctorName: confirmed.doctorName,
          },
          '*',
        );
      }
    } catch {
      setError('Network error. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  function handleDownloadIcs(conf: PublicBookingConfirmation) {
    const ics = buildBookingIcs({
      bookingId: conf.bookingId,
      clinicName: conf.clinicName,
      ...(chosenClinic ? { place: clinicPlace(chosenClinic) } : {}),
      doctorName: conf.doctorName,
      slotDate: conf.slotDate,
      slotTime: conf.slotTime,
      durationMins: conf.durationMins,
    });
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `appointment-${conf.slotDate}.ics`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div
      ref={containerRef}
      className={embedded ? 'flex flex-col bg-white font-soma text-soma-ink' : PAGE}
    >
      {embedded ? (
        <header className="flex items-baseline justify-between border-b border-soma-row bg-soma-band px-4 py-2.5">
          <span className="font-semibold text-soma-ink">{clinicDisplayName}</span>
          <span className="text-soma-sm text-soma-muted">Book appointment</span>
        </header>
      ) : (
        <ClinicBand name={clinicDisplayName}>
          <nav aria-label="Booking and privacy" className="flex shrink-0 gap-4">
            <span aria-current="page" className="inline-flex items-center font-semibold">
              Book
            </span>
            <a href={`/p/privacy/${encodeURIComponent(bookSlug)}`} className={LINK}>
              Privacy
            </a>
          </nav>
        </ClinicBand>
      )}
      <Offline />

      {unavailable ? (
        <main
          className={
            embedded
              ? 'flex flex-col items-start gap-3 p-4'
              : 'flex flex-1 flex-col items-start gap-3 p-5'
          }
        >
          <h1 className={TITLE}>Online booking is not available</h1>
          <p>Please contact the clinic reception desk to schedule an appointment.</p>
          <WordAction onClick={() => window.location.reload()}>Try again</WordAction>
        </main>
      ) : confirmation ? (
        <main
          id="booking-confirmation"
          className={
            embedded ? 'soma-in flex flex-col gap-3 p-4' : 'soma-in flex flex-1 flex-col gap-4 p-5'
          }
        >
          <p className="font-semibold">Appointment booked</p>
          <div className="bg-soma-band p-5">
            <h1 className={TITLE}>{confirmation.clinicName}</h1>
            {chosenClinic && <p>{clinicPlace(chosenClinic)}</p>}
            <p>{confirmation.doctorName}</p>
            <p className="text-[22px] font-semibold tabular-nums">
              {`${formatBookingDateChip(confirmation.slotDate, todayIso)} · ${confirmation.slotTimeLabel}`}
            </p>
          </div>
          <p>Please arrive 10 minutes before your slot for quick check-in at reception.</p>
          <div className="flex flex-wrap items-center gap-4">
            <FilledButton type="button" onClick={() => handleDownloadIcs(confirmation)}>
              Add to Calendar (.ics)
            </FilledButton>
            <WordAction
              className="self-start"
              onClick={() => {
                setConfirmation(null);
                setError(null);
                setSelectedSlotKey('');
                setVisitType('new');
                setReason('');
                void loadMeta(bookSlug);
              }}
            >
              Book another appointment
            </WordAction>
          </div>
        </main>
      ) : (
        <main id="p-book" className={embedded ? 'p-4' : 'flex-1 p-5'}>
          <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
            <div>
              <h1 className={TITLE}>Book an appointment</h1>
              <p className="text-soma-muted">
                {primaryDoctor
                  ? primaryDoctor.specialty
                    ? `${primaryDoctor.name} · ${primaryDoctor.specialty}`
                    : primaryDoctor.name
                  : clinicDisplayName}
              </p>
            </div>

            {clinics.length > 0 && (
              <div>
                <Choice
                  label="Clinic"
                  value={openingSlug ?? bookSlug}
                  onChange={(next) => void handleSelectClinic(next)}
                  options={clinics.map((c) => ({ value: c.slug, label: c.name }))}
                />
                {chosenClinic && clinicPlace(chosenClinic) && (
                  <p className="text-soma-sm text-soma-muted">{clinicPlace(chosenClinic)}</p>
                )}
              </div>
            )}

            {loading || openingSlug ? (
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
                <div role="group" aria-label="1. Choose a date">
                  <span className="block text-soma-sm text-soma-muted">1. Choose a date</span>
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

                <div role="group" aria-label="2. Choose a time">
                  <span className="block text-soma-sm text-soma-muted">2. Choose a time</span>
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
              label="3. Your WhatsApp number"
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
              label="Name (optional)"
              type="text"
              value={patientName}
              onChange={(e) => setPatientName(e.target.value)}
              placeholder="e.g. Ramesh Verma"
            />
            <Choice
              label="Visit type"
              value={visitType}
              onChange={setVisitType}
              options={[
                { value: 'new', label: 'New visit' },
                { value: 'follow_up', label: 'Follow-up' },
              ]}
            />
            <Field
              label="Reason for visit (optional)"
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
              disabled={!activeSlot || openingSlug !== null}
            >
              Book
            </FilledButton>
          </form>
        </main>
      )}
    </div>
  );
}
