import { useRef, useState, type FormEvent, type RefObject } from 'react';
import {
  CONSENT_NOTICES,
  CONSENT_NOTICE_VERSION,
  consentStanding,
  describeConsent,
  parseVitalsText,
} from '@clinic-os/schemas';
import { Choice, Field, FilledButton, SelectField, WordAction, cn } from '@clinic-os/ui';
import type { CheckInReply, CheckInRequest } from './api-client';
import { ConsentQuestion } from './ConsentQuestion';
import { MAX_FEE_INR, cashCheck, parseRupees, rupees, splitCheck } from './payment';
import {
  allergyNames,
  formatAgeSex,
  parseAgeSex,
  parseAllergies,
  type CheckInPayment,
  type DoctorOptionDto,
  type PatientMatchDto,
} from './types';

export interface ChosenPayment {
  method: CheckInPayment;
  fee: number;
  /** Change to give back for cash. */
  back: number;
  /** What was paid, when that is less than the fee. */
  paid?: number;
}

export interface NewTokenFormProps {
  searchInputRef: RefObject<HTMLInputElement | null>;
  doctors: DoctorOptionDto[];
  defaultFeeInr: number;
  /** The clinic's money dock can save a fee paid part in cash and part by UPI. */
  takesSplit: boolean;
  searchQuery: string;
  familyMatches: PatientMatchDto[];
  selectedPatient: PatientMatchDto | null;
  busy: boolean;
  offline: boolean;
  onSearchChange: (q: string) => void;
  onSelectFamilyMember: (patient: PatientMatchDto) => void;
  onAddNewMember: () => void;
  onSubmitCheckIn: (payload: CheckInRequest, chosen: ChosenPayment) => Promise<CheckInReply>;
}

const SOMEONE_NEW = 'new';
const NO_VITALS = { bp: '', temp: '', pulse: '', weight: '' };

export function NewTokenForm({
  searchInputRef,
  doctors,
  defaultFeeInr,
  takesSplit,
  searchQuery,
  familyMatches,
  selectedPatient,
  busy,
  offline,
  onSearchChange,
  onSelectFamilyMember,
  onAddNewMember,
  onSubmitCheckIn,
}: NewTokenFormProps) {
  const [fullName, setFullName] = useState('');
  const [ageSexRaw, setAgeSexRaw] = useState('');
  const [allergyText, setAllergyText] = useState('');
  const [showVitals, setShowVitals] = useState(false);
  const [vitalsDraft, setVitalsDraft] = useState(NO_VITALS);
  const [doctorId, setDoctorId] = useState('');
  const [method, setMethod] = useState<CheckInPayment>('cash');
  const [feeText, setFeeText] = useState<string | null>(null);
  const [received, setReceived] = useState('');
  const [splitCash, setSplitCash] = useState('');
  const [splitUpi, setSplitUpi] = useState('');
  const [someoneNew, setSomeoneNew] = useState(false);
  const [language, setLanguage] = useState<'en' | 'hi'>('en');
  // Always starts unanswered. Left so, nothing is saved and what the patient said before stands.
  const [ambient, setAmbient] = useState<boolean | null>(null);
  const [whatsapp, setWhatsapp] = useState<boolean | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const request = useRef<{ who: string; id: string } | null>(null);

  const clearConsent = () => {
    setAmbient(null);
    setWhatsapp(null);
  };

  /** Empties everything that came from, or was agreed by, the person chosen before. */
  const clearPerson = () => {
    setFullName('');
    setAgeSexRaw('');
    setAllergyText('');
    clearConsent();
    setFormError(null);
  };

  const selectMember = (patient: PatientMatchDto) => {
    setSomeoneNew(false);
    setFullName(patient.full_name);
    setAgeSexRaw(formatAgeSex(patient.age_years, patient.sex));
    setAllergyText(allergyNames(patient.allergies));
    clearConsent();
    const asked = patient.consents?.ambient_recording ?? patient.consents?.whatsapp_rx;
    if (asked) setLanguage(asked.language);
    setFormError(null);
    onSelectFamilyMember(patient);
  };

  const addMember = () => {
    setSomeoneNew(true);
    clearPerson();
    onAddNewMember();
  };

  const chosenDoctor = doctorId || (doctors.length === 1 ? (doctors[0]?.id ?? '') : '');
  const said = selectedPatient?.consents;
  const mayRecord = ambient ?? consentStanding(said?.ambient_recording) === 'agreed';
  const unanswered =
    (ambient === null && !said?.ambient_recording) || (whatsapp === null && !said?.whatsapp_rx);
  const feeValue = feeText ?? String(defaultFeeInr);
  const fee = parseRupees(feeValue);
  const cash = method === 'cash' && fee !== null ? cashCheck(fee, received) : { back: 0, short: 0 };
  const feeError =
    fee === null || fee > MAX_FEE_INR ? `Enter an amount up to ${rupees(MAX_FEE_INR)}` : '';
  const split = method === 'split' && fee !== null ? splitCheck(fee, splitCash, splitUpi) : null;
  const payError =
    cash === null
      ? 'Enter the cash received in rupees'
      : cash.short > 0
        ? `${rupees(cash.short)} short. ${
            takesSplit
              ? 'Took only a part of it? Choose Split or part.'
              : 'Take the full fee, or choose Pay later.'
          }`
        : (split?.problem ?? '');

  const staysDue = method === 'due' ? (fee ?? 0) : (split?.due ?? 0);

  const reset = () => {
    setFullName('');
    setAgeSexRaw('');
    setAllergyText('');
    setShowVitals(false);
    setVitalsDraft(NO_VITALS);
    setMethod('cash');
    setFeeText(null);
    setReceived('');
    setSplitCash('');
    setSplitUpi('');
    setSomeoneNew(false);
    clearConsent();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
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
    const { vitals, problems } = parseVitalsText(vitalsDraft);
    if (problems.length > 0) {
      setFormError(problems.join(' '));
      return;
    }
    if (fee === null || feeError || cash === null || payError) return;

    const onRecord = selectedPatient?.allergies ?? [];
    const allergies = parseAllergies(allergyText, onRecord);
    const allergiesChanged = allergyText.trim() !== allergyNames(onRecord).trim();
    const parsedAgeSex = parseAgeSex(ageSexRaw);

    const who = selectedPatient ? selectedPatient.id : `${searchQuery.trim()}|${fullName.trim()}`;
    if (request.current?.who !== who) request.current = { who, id: crypto.randomUUID() };

    const payload: CheckInRequest = {
      request_id: request.current.id,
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
      ...(selectedPatient && allergiesChanged
        ? { allergies, allergies_shown: onRecord.map((a) => a.substance) }
        : {}),
      ...(Object.values(vitals).some((v) => v !== null) ? { vitals } : {}),
      doctor_id: chosenDoctor || null,
      fee_status: method,
      fee_amount_paise: fee * 100,
      ...(split ? { fee_split: { cash_paise: split.cash * 100, upi_paise: split.upi * 100 } } : {}),
      consent: {
        ambient_recording: ambient,
        whatsapp_rx: whatsapp,
        language,
        notice_version: CONSENT_NOTICE_VERSION,
      },
    };

    try {
      await onSubmitCheckIn(payload, {
        method,
        fee,
        back: cash.back,
        ...(split ? { paid: split.cash + split.upi } : {}),
      });
      request.current = null;
      reset();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Check-in failed');
    }
  };

  const vital = (key: keyof typeof NO_VITALS, label: string) => (
    <Field
      label={label}
      value={vitalsDraft[key]}
      onChange={(e) => setVitalsDraft((v) => ({ ...v, [key]: e.target.value }))}
      className="flex-1 basis-16"
    />
  );

  return (
    <form
      aria-label="New token"
      onSubmit={(e) => void handleSubmit(e)}
      className="flex min-w-0 flex-col bg-soma-wash lg:w-[360px] lg:shrink-0 min-[1400px]:w-[430px]"
      noValidate
    >
      <div className="flex flex-col gap-1 px-5 py-3 min-[1400px]:gap-2 min-[1400px]:px-7 min-[1400px]:py-5">
        <h1 className="font-soma-head text-soma-title">New token</h1>
        <Field
          ref={searchInputRef}
          label="Phone or name"
          type="search"
          autoComplete="off"
          value={searchQuery}
          onChange={(e) => {
            setSomeoneNew(false);
            if (selectedPatient) clearPerson();
            onSearchChange(e.target.value);
          }}
        />

        {familyMatches.length > 0 && (
          <Choice
            label="Who is here?"
            options={[
              ...familyMatches.map((m) => {
                const age = formatAgeSex(m.age_years, m.sex);
                const first = m.full_name.split(/\s+/)[0] ?? m.full_name;
                return { value: m.id, label: age ? `${first}, ${age}` : first };
              }),
              { value: SOMEONE_NEW, label: 'Someone new' },
            ]}
            value={selectedPatient?.id ?? (someoneNew ? SOMEONE_NEW : null)}
            onChange={(id) => {
              if (id === SOMEONE_NEW) return addMember();
              const match = familyMatches.find((m) => m.id === id);
              if (match) selectMember(match);
            }}
          />
        )}

        <div className="flex gap-5">
          <Field
            label="Name"
            value={selectedPatient ? selectedPatient.full_name : fullName}
            readOnly={Boolean(selectedPatient)}
            onChange={(e) => setFullName(e.target.value)}
            className="flex-[2]"
          />
          <Field
            label="Age, sex"
            placeholder="62M"
            value={
              selectedPatient
                ? formatAgeSex(selectedPatient.age_years, selectedPatient.sex)
                : ageSexRaw
            }
            readOnly={Boolean(selectedPatient)}
            onChange={(e) => setAgeSexRaw(e.target.value)}
            className="flex-1"
          />
        </div>

        <div className="flex gap-5">
          <Field
            label="Allergies"
            placeholder="Comma separated"
            value={allergyText}
            onChange={(e) => setAllergyText(e.target.value)}
            className="flex-1"
          />
          <SelectField
            label="Doctor"
            value={chosenDoctor}
            onChange={(e) => setDoctorId(e.target.value)}
            className="flex-1"
          >
            {doctors.length !== 1 && <option value="">Any doctor</option>}
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </SelectField>
        </div>

        {showVitals ? (
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {vital('bp', 'BP')}
            {vital('temp', 'Temp °F')}
            {vital('pulse', 'Pulse')}
            {vital('weight', 'Weight kg')}
          </div>
        ) : (
          <WordAction className="self-start" onClick={() => setShowVitals(true)}>
            Add vitals
          </WordAction>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-1 bg-soma-band px-5 py-3 min-[1400px]:gap-2 min-[1400px]:px-7 min-[1400px]:py-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-soma-h2">Payment</h2>
          <Field
            label="Fee, ₹"
            inputMode="numeric"
            value={feeValue}
            onChange={(e) => setFeeText(e.target.value)}
            {...(feeError ? { error: feeError } : {})}
            className="flex w-36 flex-wrap items-center gap-x-3 [&>input]:w-20 [&>input]:text-right"
          />
        </div>
        <Choice
          label="How they pay"
          options={[
            { value: 'cash', label: 'Cash' },
            { value: 'upi', label: 'UPI' },
            // Not offered where it can't be saved: with no money dock on, or one that takes one method.
            ...(takesSplit || method === 'split'
              ? [{ value: 'split' as const, label: 'Split or part' }]
              : []),
            { value: 'due', label: 'Pay later' },
          ]}
          value={method}
          onChange={(v) => {
            setMethod(v);
            setReceived('');
            setSplitCash('');
            setSplitUpi('');
          }}
        />
        {method === 'split' && (
          <div className="flex gap-5">
            <Field
              label="Cash, ₹"
              inputMode="numeric"
              value={splitCash}
              onChange={(e) => setSplitCash(e.target.value)}
              className="flex-1"
            />
            <Field
              label="UPI, ₹"
              inputMode="numeric"
              value={splitUpi}
              onChange={(e) => setSplitUpi(e.target.value)}
              className="flex-1"
            />
          </div>
        )}
        {method === 'cash' && (
          <div className="flex items-end gap-4">
            <Field
              label="Cash received, ₹"
              inputMode="numeric"
              placeholder={fee === null ? '' : String(fee)}
              value={received}
              onChange={(e) => setReceived(e.target.value)}
              className="flex-1"
            />
            {[500, 1000]
              .filter((note) => fee !== null && note >= fee)
              .map((note) => (
                <WordAction key={note} onClick={() => setReceived(String(note))}>
                  {rupees(note)}
                </WordAction>
              ))}
          </div>
        )}
        <p
          aria-live="polite"
          className={cn(
            'font-semibold empty:hidden',
            payError ? 'text-soma-red' : staysDue > 0 ? 'text-soma-amber' : 'text-soma-pen',
          )}
        >
          {payError ||
            (staysDue > 0
              ? `${rupees(staysDue)} stays due`
              : cash && cash.back > 0
                ? `Give back ${rupees(cash.back)}`
                : '')}
        </p>

        <Choice
          label="Consent language"
          options={[
            { value: 'en', label: 'English' },
            { value: 'hi', label: 'हिन्दी' },
          ]}
          value={language}
          onChange={setLanguage}
          className="flex items-center gap-4"
        />
        <ConsentQuestion
          purpose="ambient_recording"
          language={language}
          before={said?.ambient_recording}
          answer={ambient}
          onAnswer={setAmbient}
        />
        <ConsentQuestion
          purpose="whatsapp_rx"
          language={language}
          before={said?.whatsapp_rx}
          answer={whatsapp}
          onAnswer={setWhatsapp}
        />
        <p lang={language} className="text-soma-sm text-soma-muted empty:hidden">
          {[
            unanswered && describeConsent(null, language),
            !mayRecord && CONSENT_NOTICES[language].without_recording,
          ]
            .filter(Boolean)
            .join(' ')}
        </p>

        {/* The consent words are long: the button stays on screen while they are read. */}
        <div className="sticky bottom-0 -mx-5 flex flex-col gap-1 bg-soma-band px-5 py-2 min-[1400px]:-mx-7 min-[1400px]:px-7">
          {formError && (
            <p role="alert" className="font-semibold text-soma-red">
              {formError}
            </p>
          )}

          <FilledButton
            type="submit"
            busy={busy}
            busyLabel="Giving token"
            disabled={offline}
            className="mt-1 w-full"
          >
            Give token
          </FilledButton>
        </div>
      </div>
    </form>
  );
}
