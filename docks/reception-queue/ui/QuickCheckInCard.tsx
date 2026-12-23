import { DockSlot } from '@clinic-os/dock-sdk/react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { useState, type FormEvent, type RefObject } from 'react';
import { cn } from '@clinic-os/ui';
import type { CheckInRequest } from './api-client';
import {
  CONSENT_NOTICES,
  formatAgeSex,
  parseAgeSex,
  parseVitalsDraft,
  type DoctorOptionDto,
  type FeeStatus,
  type PatientMatchDto,
} from './types';

export interface QuickCheckInCardProps {
  searchInputRef: RefObject<HTMLInputElement | null>;
  doctors: DoctorOptionDto[];
  defaultFeeInr: number;
  noticeVersion: string;
  searchQuery: string;
  familyMatches: PatientMatchDto[];
  selectedPatient: PatientMatchDto | null;
  busy: boolean;
  onSearchChange: (q: string) => void;
  onSelectFamilyMember: (patient: PatientMatchDto) => void;
  onAddNewMember: () => void;
  onSubmitCheckIn: (payload: CheckInRequest) => Promise<void>;
}

export function QuickCheckInCard({
  searchInputRef,
  doctors,
  defaultFeeInr,
  noticeVersion,
  searchQuery,
  familyMatches,
  selectedPatient,
  busy,
  onSearchChange,
  onSelectFamilyMember,
  onAddNewMember,
  onSubmitCheckIn,
}: QuickCheckInCardProps) {
  const [fullName, setFullName] = useState('');
  const [ageSexRaw, setAgeSexRaw] = useState('');
  const [bp, setBp] = useState('');
  const [temp, setTemp] = useState('');
  const [pulse, setPulse] = useState('');
  const [weight, setWeight] = useState('');
  const [allergyText, setAllergyText] = useState('');
  const [doctorId, setDoctorId] = useState<string>(doctors[0]?.id ?? '');
  const [feeStatus, setFeeStatus] = useState<FeeStatus>('upi');
  const [consentLanguage, setConsentLanguage] = useState<'en' | 'hi'>('en');
  const [ambientConsent, setAmbientConsent] = useState<boolean>(true);
  const [whatsappConsent, setWhatsappConsent] = useState<boolean>(true);
  const [formError, setFormError] = useState<string | null>(null);

  const selectMember = (patient: PatientMatchDto) => {
    setFullName(patient.full_name);
    setAgeSexRaw(formatAgeSex(patient.age_years, patient.sex));
    setAllergyText(patient.allergies.map((a) => a.substance).join(', '));
    if (patient.ambient_consent_granted !== null) {
      setAmbientConsent(patient.ambient_consent_granted);
    }
    if (patient.whatsapp_consent_granted !== null) {
      setWhatsappConsent(patient.whatsapp_consent_granted);
    }
    if (patient.consent_language) setConsentLanguage(patient.consent_language);
    setFormError(null);
    onSelectFamilyMember(patient);
  };

  const addMember = () => {
    setFullName('');
    setAgeSexRaw('');
    setAllergyText('');
    setFormError(null);
    onAddNewMember();
  };

  const effectiveDoctorId = doctorId || doctors[0]?.id || null;
  const notice = CONSENT_NOTICES[consentLanguage];

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const allergies = allergyText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((substance) => ({ substance, reaction: null, severity: null }));

    const vitals = parseVitalsDraft({ bp, temp, pulse, weight });
    const parsedAgeSex = parseAgeSex(ageSexRaw);

    if (!selectedPatient) {
      if (!searchQuery.trim()) {
        setFormError('Enter phone number');
        searchInputRef.current?.focus();
        return;
      }
      if (!fullName.trim()) {
        setFormError('Enter patient name');
        return;
      }
    }

    const payload: CheckInRequest = {
      ...(selectedPatient
        ? { patient_id: selectedPatient.id }
        : {
            new_patient: {
              phone: searchQuery.trim(),
              full_name: fullName.trim(),
              age_years: parsedAgeSex.age_years,
              sex: parsedAgeSex.sex,
              allergies,
            },
          }),
      ...(selectedPatient && allergyText.trim() ? { allergies } : {}),
      ...(vitals ? { vitals } : {}),
      doctor_id: effectiveDoctorId,
      fee_status: feeStatus,
      fee_amount_paise: defaultFeeInr * 100,
      consent: {
        ambient_recording: ambientConsent,
        whatsapp_rx: whatsappConsent,
        language: consentLanguage,
        notice_version: noticeVersion,
      },
    };

    try {
      await onSubmitCheckIn(payload);
      setFullName('');
      setAgeSexRaw('');
      setBp('');
      setTemp('');
      setPulse('');
      setWeight('');
      setAllergyText('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Check-in failed');
    }
  };

  return (
    <section
      aria-label="Quick check-in"
      className="lg:col-span-4 bg-light-surface border-r border-light-outline-variant p-gutter-lg flex flex-col gap-gutter-md"
    >
      <div className="flex items-center justify-between">
        <h1 className="font-headline text-headline-md text-light-on-surface">Quick Check-In</h1>
        <kbd className="font-mono text-mono-sm text-light-on-surface-variant px-1.5 py-0.5 rounded border border-light-outline-variant bg-light-surface-container-low">
          N
        </kbd>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 flex flex-col gap-gutter-md">
        <label className="flex flex-col gap-gutter-xs">
          <span className="font-label text-label-sm text-light-on-surface-variant">
            Phone or Name
          </span>
          <input
            ref={searchInputRef}
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="98201 44120 or patient name"
            className="w-full min-h-[44px] px-gutter-md rounded-lg border border-light-primary bg-light-surface font-body text-body-md tabular-nums focus:outline-none focus:ring-1 focus:ring-light-primary"
          />
        </label>

        {familyMatches.length > 0 && (
          <div className="flex flex-col gap-gutter-xs">
            <span className="font-label text-label-sm text-light-on-surface-variant">
              Family Members
            </span>
            <div className="flex flex-wrap items-center gap-gutter-xs">
              {familyMatches.map((m) => {
                const active = selectedPatient?.id === m.id;
                const firstName = m.full_name.split(/\s+/)[0] ?? m.full_name;
                const badge = formatAgeSex(m.age_years, m.sex);
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => selectMember(m)}
                    className={cn(
                      'min-h-[36px] px-gutter-md rounded-full font-label text-label-sm transition-colors duration-state-change',
                      active
                        ? 'bg-light-primary text-light-on-primary'
                        : 'bg-light-surface-container border border-light-outline-variant text-light-on-surface hover:border-light-primary',
                    )}
                  >
                    {firstName}
                    {badge ? ` ${badge}` : ''}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={addMember}
                className="min-h-[36px] px-gutter-md rounded-full border border-dashed border-light-outline text-light-primary font-label text-label-sm hover:bg-light-surface-container-low"
              >
                + Add Member
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-3 gap-gutter-sm">
          <label className="col-span-2 flex flex-col gap-gutter-xs">
            <span className="font-label text-label-sm text-light-on-surface-variant">
              Patient Name
            </span>
            <input
              type="text"
              value={selectedPatient ? selectedPatient.full_name : fullName}
              readOnly={Boolean(selectedPatient)}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Ramesh Kulkarni"
              className={cn(
                'min-h-[44px] px-gutter-sm rounded-lg border border-light-outline-variant font-body text-body-sm',
                selectedPatient && 'bg-light-surface-container-low text-light-on-surface',
              )}
            />
          </label>
          <label className="flex flex-col gap-gutter-xs">
            <span className="font-label text-label-sm text-light-on-surface-variant">
              Age / Sex
            </span>
            <input
              type="text"
              value={
                selectedPatient
                  ? formatAgeSex(selectedPatient.age_years, selectedPatient.sex)
                  : ageSexRaw
              }
              readOnly={Boolean(selectedPatient)}
              onChange={(e) => setAgeSexRaw(e.target.value)}
              placeholder="62M"
              className={cn(
                'min-h-[44px] px-gutter-sm rounded-lg border border-light-outline-variant font-body text-body-sm tabular-nums',
                selectedPatient && 'bg-light-surface-container-low text-light-on-surface',
              )}
            />
          </label>
        </div>

        <details className="rounded-lg bg-light-surface-container-low border border-light-outline-variant p-gutter-sm">
          <summary className="font-label text-label-sm text-light-on-surface-variant cursor-pointer">
            Vitals &amp; Allergies (Optional)
          </summary>
          <div className="grid grid-cols-4 gap-gutter-xs mt-gutter-sm tabular-nums">
            <input
              type="text"
              aria-label="BP"
              placeholder="BP"
              value={bp}
              onChange={(e) => setBp(e.target.value)}
              className="min-h-[36px] px-gutter-xs rounded border border-light-outline-variant bg-light-surface font-body text-body-sm"
            />
            <input
              type="text"
              aria-label="Temp"
              placeholder="Temp °F"
              value={temp}
              onChange={(e) => setTemp(e.target.value)}
              className="min-h-[36px] px-gutter-xs rounded border border-light-outline-variant bg-light-surface font-body text-body-sm"
            />
            <input
              type="text"
              aria-label="Pulse"
              placeholder="Pulse"
              value={pulse}
              onChange={(e) => setPulse(e.target.value)}
              className="min-h-[36px] px-gutter-xs rounded border border-light-outline-variant bg-light-surface font-body text-body-sm"
            />
            <input
              type="text"
              aria-label="Weight kg"
              placeholder="Wt kg"
              value={weight}
              onChange={(e) => setWeight(e.target.value)}
              className="min-h-[36px] px-gutter-xs rounded border border-light-outline-variant bg-light-surface font-body text-body-sm"
            />
          </div>
          <label className="mt-gutter-sm flex flex-col gap-gutter-xs">
            <span className="font-label text-label-sm text-light-on-surface-variant">
              Allergies (comma-separated)
            </span>
            <input
              type="text"
              placeholder="e.g. Penicillin"
              value={allergyText}
              onChange={(e) => setAllergyText(e.target.value)}
              className="min-h-[36px] px-gutter-sm rounded border border-light-outline-variant bg-light-surface font-body text-body-sm"
            />
          </label>
        </details>

        <div className="grid grid-cols-2 gap-gutter-sm">
          <label className="flex flex-col gap-gutter-xs">
            <span className="font-label text-label-sm text-light-on-surface-variant">Doctor</span>
            <select
              value={effectiveDoctorId ?? ''}
              onChange={(e) => setDoctorId(e.target.value)}
              className="min-h-[44px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-sm"
            >
              {doctors.length === 0 ? (
                <option value="">Duty Doctor</option>
              ) : (
                doctors.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))
              )}
            </select>
          </label>

          <div className="flex flex-col gap-gutter-xs">
            <span className="font-label text-label-sm text-light-on-surface-variant">
              Fee (₹{defaultFeeInr})
            </span>
            <div className="grid grid-cols-3 gap-gutter-xs" role="group" aria-label="Fee status">
              {(
                [
                  ['upi', 'UPI'],
                  ['cash', 'Cash'],
                  ['due', 'Due'],
                ] as const
              ).map(([value, label]) => {
                const selected = feeStatus === value;
                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setFeeStatus(value)}
                    className={cn(
                      'min-h-[44px] rounded-lg border font-label text-label-sm transition-colors duration-state-change',
                      selected && value !== 'due'
                        ? 'bg-safety-green-bg border-safety-green text-on-safety-green-bg'
                        : selected
                          ? 'bg-safety-amber-bg border-safety-amber text-on-safety-amber-bg'
                          : 'border-light-outline-variant text-light-on-surface-variant hover:bg-light-surface-container-low',
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* DPDP Consent Capture (D-004): strictly one language at a time */}
        <div className="rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-sm flex flex-col gap-gutter-xs">
          <div className="flex items-center justify-between gap-gutter-sm">
            <span className="font-label text-label-sm text-light-on-surface flex items-center gap-1.5">
              {ambientConsent ? (
                <ShieldCheck className="w-4 h-4 text-safety-green shrink-0" aria-hidden="true" />
              ) : (
                <ShieldAlert className="w-4 h-4 text-safety-amber shrink-0" aria-hidden="true" />
              )}
              DPDP Consent
            </span>
            <select
              aria-label="Consent language"
              value={consentLanguage}
              onChange={(e) => setConsentLanguage(e.target.value === 'hi' ? 'hi' : 'en')}
              className="h-7 px-2 rounded border border-light-outline-variant bg-light-surface font-body text-body-sm"
            >
              <option value="en">English</option>
              <option value="hi">हिन्दी</option>
            </select>
          </div>

          <label className="flex items-start gap-2 cursor-pointer font-body text-body-sm text-light-on-surface">
            <input
              type="checkbox"
              checked={ambientConsent}
              onChange={(e) => setAmbientConsent(e.target.checked)}
              className="mt-1 rounded border-light-outline text-clinical-teal focus:ring-clinical-teal"
            />
            <span>{notice.ambientLabel}</span>
          </label>

          <label className="flex items-start gap-2 cursor-pointer font-body text-body-sm text-light-on-surface-variant">
            <input
              type="checkbox"
              checked={whatsappConsent}
              onChange={(e) => setWhatsappConsent(e.target.checked)}
              className="mt-1 rounded border-light-outline text-clinical-teal focus:ring-clinical-teal"
            />
            <span>{notice.whatsappLabel}</span>
          </label>

          {!ambientConsent && (
            <p className="font-body text-body-sm text-safety-amber">{notice.retentionNote}</p>
          )}
        </div>

        {formError && (
          <p role="alert" className="font-body text-body-sm text-safety-red">
            {formError}
          </p>
        )}

        <button
          type="submit"
          disabled={busy}
          className="mt-auto min-h-[44px] w-full rounded-lg bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-lg transition-colors duration-state-change disabled:opacity-60"
        >
          {busy ? 'Issuing Token…' : 'Issue Token (Enter)'}
        </button>
      </form>

      {/* Outside the check-in form: dock fills may contain their own forms. */}
      <DockSlot name="reception.side-panel" />
    </section>
  );
}
