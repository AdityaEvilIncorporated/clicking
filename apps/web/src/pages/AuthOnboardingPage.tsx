import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  Choice,
  Field,
  FilledButton,
  Logo,
  MessageLine,
  OfflineMessage,
  OpeningSoma,
  WordAction,
} from '@clinic-os/ui';
import {
  authClient,
  signOut as endSession,
  ClinicUnfinished,
  completeOnboarding,
  fetchMe,
  selectWorkspace,
  type MeResponseDto,
  type WorkspaceMembershipDto,
} from '../lib/auth-client';
import { landingPath } from '../lib/post-sign-in-path';

export { landingPath };

export type OnboardingStep = 0 | 1 | 2 | 3;

export interface AuthOnboardingPageProps {
  initialStep?: OnboardingStep;
  onNavigate?: (path: string, role?: WorkspaceMembershipDto['role']) => void;
  /** Skips initial `/api/me` fetch in isolated unit/preview renders if true. */
  skipSessionCheck?: boolean;
}

/** What the server answers for an email code that can't be used. */
const WRONG_EMAIL_CODE = new Set(['INVALID_OTP', 'OTP_EXPIRED']);

/** The nearest whole number of millimetres inside the allowed range. */
function clampMm(raw: string, min: number, max: number): number {
  const n = Math.round(Number(raw));
  if (!raw.trim() || !Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function formatE164FromDigits(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  if (digits.length >= 8 && digits.length <= 15) return `+${digits}`;
  return null;
}

export function AuthOnboardingPage({
  initialStep = 0,
  onNavigate,
  skipSessionCheck = false,
}: AuthOnboardingPageProps) {
  const [step, setStep] = useState<OnboardingStep>(initialStep);
  const [booting, setBooting] = useState<boolean>(!skipSessionCheck);
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Auth state
  const [email, setEmail] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [code, setCode] = useState('');
  /** The email code was right and this account has the authenticator app on. */
  const [appCodeNeeded, setAppCodeNeeded] = useState(false);
  const [appCode, setAppCode] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [me, setMe] = useState<MeResponseDto | null>(null);
  const [showWorkspacePicker, setShowWorkspacePicker] = useState(false);
  /** The person chose to set up a new clinic. Nobody gets there by just signing in (T-129). */
  const [settingUp, setSettingUp] = useState(false);
  const [stillWaiting, setStillWaiting] = useState(false);

  // Step 1: Clinic details. Nothing is filled in for the person.
  const [clinicName, setClinicName] = useState('');
  const [city, setCity] = useState('');
  const [phoneDigits, setPhoneDigits] = useState('');
  const [practiceType, setPracticeType] = useState<'solo' | 'polyclinic' | 'specialty'>('solo');

  // Step 2: Doctor credentials
  const [doctorSkipped, setDoctorSkipped] = useState(false);
  const [doctorName, setDoctorName] = useState('');
  const [qualifications, setQualifications] = useState('');
  const [regNumber, setRegNumber] = useState('');
  const [council, setCouncil] = useState('');

  // Step 3: Stationery & margins
  const [paperMode, setPaperMode] = useState<'blank' | 'preprinted'>('blank');
  const [paperSize, setPaperSize] = useState<'A4' | 'A5'>('A4');
  const [topMargin, setTopMargin] = useState('28');
  const [bottomMargin, setBottomMargin] = useState('24');
  /** Created, but not finished: trying again must not make a second clinic. */
  const [unfinished, setUnfinished] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const topMarginMm = clampMm(topMargin, 12, 64);
  const bottomMarginMm = clampMm(bottomMargin, 12, 48);

  const navigate = (path: string, role?: WorkspaceMembershipDto['role']) => {
    if (onNavigate) {
      onNavigate(path, role);
      return;
    }
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  };

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (skipSessionCheck) return;
    let cancelled = false;
    (async () => {
      try {
        const account = await fetchMe();
        if (cancelled) return;
        setMe(account);
        // Whatever the address was: sign in first, then the clinics this person belongs to.
        setStep(0);
        setShowWorkspacePicker((account?.memberships.length ?? 0) > 0);
      } catch {
        if (cancelled) return;
        setStep(0);
        setErrorMsg('Could not check whether you are signed in.');
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [skipSessionCheck]);

  const handleSendOtp = async () => {
    setErrorMsg(null);
    setToastMsg(null);
    const cleaned = email.trim().toLowerCase();
    if (!cleaned || !cleaned.includes('@')) {
      setErrorMsg('Enter a valid email address.');
      return;
    }
    setAuthBusy(true);
    try {
      const res = await authClient.emailOtp.sendVerificationOtp({
        email: cleaned,
        type: 'sign-in',
      });
      if (res.error) {
        setErrorMsg(res.error.message ?? 'Could not send the code.');
        return;
      }
      setOtpSent(true);
      setToastMsg('We emailed you a 6-digit code.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not send the code.');
    } finally {
      setAuthBusy(false);
    }
  };

  /** Back to the email step. A used code never works twice, so it is cleared. */
  const startAgain = () => {
    setAppCodeNeeded(false);
    setAppCode('');
    setOtpSent(false);
    setCode('');
  };

  /** Asks who is signed in and opens their clinic. The server accepts a waiting invitation here. */
  const openClinic = async () => {
    const account = await fetchMe();
    setToastMsg(null);
    setMe(account);
    const memberships = account?.memberships ?? [];
    const only = memberships.length === 1 ? memberships[0] : undefined;
    if (only) {
      await selectWorkspace(only.clinic_id);
      navigate(landingPath(only.role), only.role);
    } else if (memberships.length > 0) {
      setShowWorkspacePicker(true);
    }
    return account;
  };

  /** After the last code. No session here means that the sign-in did not work: say so. */
  const enter = async () => {
    const account = await openClinic();
    if (account !== null) return;
    startAgain();
    setErrorMsg('The sign-in did not work. Send a new code and try again.');
  };

  const handleCheckAgain = async () => {
    setErrorMsg(null);
    setStillWaiting(false);
    setAuthBusy(true);
    try {
      const account = await openClinic();
      setStillWaiting(account?.memberships.length === 0);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not check. Try again.');
    } finally {
      setAuthBusy(false);
    }
  };

  const signOut = async () => {
    setErrorMsg(null);
    setToastMsg(null);
    try {
      const res = await endSession();
      if (res.error) throw new Error();
    } catch {
      setErrorMsg('Could not sign out. Try again.');
      return;
    }
    setMe(null);
    setShowWorkspacePicker(false);
    setStillWaiting(false);
    setStep(0);
    startAgain();
    setEmail('');
  };

  const handleVerifyOtp = async () => {
    setErrorMsg(null);
    const cleaned = email.trim().toLowerCase();
    if (!cleaned || !cleaned.includes('@')) {
      setErrorMsg('Enter your email address first.');
      return;
    }
    if (code.length !== 6) {
      setErrorMsg('Enter the 6-digit code.');
      return;
    }
    setAuthBusy(true);
    try {
      const res = await authClient.signIn.emailOtp({
        email: cleaned,
        otp: code,
      });
      if (res.error) {
        setErrorMsg(
          WRONG_EMAIL_CODE.has(res.error.code ?? '')
            ? 'That code is wrong, too old or was replaced. Use the one in the newest email.'
            : (res.error.message ?? 'Sign-in failed. Please try again.'),
        );
        return;
      }
      if ('twoFactorRedirect' in res.data && res.data.twoFactorRedirect) {
        setToastMsg(null);
        setAppCodeNeeded(true);
        return;
      }
      await enter();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Sign-in failed. Please try again.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleVerifyAppCode = async () => {
    setErrorMsg(null);
    if (appCode.length !== 6) {
      setErrorMsg('Enter the 6-digit code from the app.');
      return;
    }
    setAuthBusy(true);
    try {
      const res = await authClient.twoFactor.verifyTotp({ code: appCode });
      if (res.error?.code === 'INVALID_TWO_FACTOR_COOKIE') {
        startAgain();
        setErrorMsg('That took too long. Send a new code to your email.');
        return;
      }
      if (res.error) {
        setErrorMsg(
          res.error.code === 'INVALID_CODE'
            ? 'That code is wrong. Use the one the app shows now.'
            : (res.error.message ?? 'Sign-in failed. Please try again.'),
        );
        return;
      }
      await enter();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Sign-in failed. Please try again.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handlePickWorkspace = async (m: WorkspaceMembershipDto) => {
    setErrorMsg(null);
    setAuthBusy(true);
    try {
      await selectWorkspace(m.clinic_id);
      navigate(landingPath(m.role), m.role);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not open clinic');
    } finally {
      setAuthBusy(false);
    }
  };

  /** Printed on every prescription, so none of it is ever guessed. */
  const doctorComplete = () =>
    [doctorName, regNumber, council].every((v) => v.trim()) &&
    qualifications.split(',').some((v) => v.trim());

  const handleCompleteOnboarding = async () => {
    setErrorMsg(null);
    const trimmedClinic = clinicName.trim();
    if (!trimmedClinic) {
      setErrorMsg('Clinic name is required.');
      setStep(1);
      return;
    }

    const parsedQuals = qualifications
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const includeDoctor = !doctorSkipped && doctorComplete();

    setSubmitting(true);
    try {
      await completeOnboarding({
        ...(unfinished ? { clinic_id: unfinished } : {}),
        clinic_name: trimmedClinic,
        city: city.trim() || null,
        state: null,
        data_region: 'ap-mumbai-1',
        practice_type: practiceType,
        phone: formatE164FromDigits(phoneDigits),
        doctor: includeDoctor
          ? {
              full_name: doctorName.trim(),
              registration_number: regNumber.trim(),
              council: council.trim(),
              qualifications: parsedQuals,
              specialty: null,
              signature_url: null,
            }
          : null,
        letterhead: {
          mode: paperMode,
          paper_size: paperSize,
          top_margin_mm: topMarginMm,
          bottom_margin_mm: bottomMarginMm,
        },
      });
      navigate(landingPath('owner'), 'owner');
    } catch (err) {
      if (err instanceof ClinicUnfinished) setUnfinished(err.clinicId);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save clinic setup.');
    } finally {
      setSubmitting(false);
    }
  };

  if (booting) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-soma-wash">
        <OpeningSoma />
      </div>
    );
  }

  const goTo = (next: OnboardingStep) => {
    setErrorMsg(null);
    setToastMsg(null);
    setStep(next);
  };
  const submit = (action: () => void) => (e: FormEvent) => {
    e.preventDefault();
    action();
  };
  const heading = (text: string, count?: number): ReactNode => (
    <div>
      {count && <p className="text-soma-sm text-soma-muted">Step {count} of 3</p>}
      <h1 className="font-soma-head text-[34px] font-bold leading-tight">{text}</h1>
    </div>
  );
  const column = 'soma-in mx-auto flex w-full max-w-[440px] flex-col gap-4';
  const picking = step === 0 && showWorkspacePicker && me;
  const uninvited = me !== null && me.memberships.length === 0 && !settingUp;
  const signingIn = step === 0 && !showWorkspacePicker && !uninvited;

  return (
    <div className="flex min-h-screen flex-col bg-soma-wash font-soma text-soma-md text-soma-ink print:bg-white">
      <OfflineMessage offline={isOffline} />
      <header className="px-6 py-5 print:hidden">
        <Logo size={30} />
      </header>

      <main className="flex flex-1 flex-col justify-center px-6 pb-20 print:p-0">
        <div className="mx-auto w-full max-w-[440px] empty:hidden print:hidden">
          {errorMsg && <MessageLine tone="danger" lead={errorMsg} className="mb-4" />}
          {toastMsg && <MessageLine lead={toastMsg} className="mb-4" />}
        </div>

        {picking && (
          <div className={column}>
            <p className="break-words text-soma-sm text-soma-muted">Signed in as {me.user.email}</p>
            {heading('Choose a clinic')}
            <ul>
              {me.memberships.map((m) => (
                <li
                  key={m.clinic_id}
                  className="flex flex-wrap items-center justify-between gap-x-4 border-b border-soma-row py-1"
                >
                  <span>
                    <strong className="font-semibold">{m.clinic_name}</strong>{' '}
                    <span className="text-soma-muted">
                      {m.role}
                      {m.city ? `, ${m.city}` : ''}
                    </span>
                  </span>
                  <WordAction
                    disabled={authBusy}
                    aria-label={`Open ${m.clinic_name}`}
                    onClick={() => void handlePickWorkspace(m)}
                  >
                    Open
                  </WordAction>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap justify-between gap-x-6">
              <WordAction
                onClick={() => {
                  setShowWorkspacePicker(false);
                  goTo(1);
                }}
              >
                Set up a new clinic
              </WordAction>
              <WordAction onClick={() => void signOut()}>Sign out</WordAction>
            </div>
          </div>
        )}

        {uninvited && (
          <div className={column}>
            {heading('No invitation yet')}
            <p className="break-words text-soma-lg">
              No clinic has invited <strong className="font-semibold">{me.user.email}</strong> yet.
              Ask the clinic&apos;s owner to invite this address.
            </p>
            {stillWaiting && <MessageLine lead="Still no invitation for this address." />}
            <FilledButton
              busy={authBusy}
              busyLabel="Checking"
              onClick={() => void handleCheckAgain()}
            >
              Check again
            </FilledButton>
            <WordAction className="self-start" onClick={() => void signOut()}>
              Use another address
            </WordAction>
            <div className="border-t border-soma-row pt-3">
              <WordAction
                onClick={() => {
                  setSettingUp(true);
                  setStillWaiting(false);
                  goTo(1);
                }}
              >
                I am setting up a new clinic
              </WordAction>
            </div>
          </div>
        )}

        {signingIn && appCodeNeeded && (
          <form noValidate className={column} onSubmit={submit(() => void handleVerifyAppCode())}>
            {heading('One more code')}
            <p className="break-words">
              <strong className="font-semibold">{email.trim()}</strong> is also protected by your
              authenticator app.
            </p>
            <Field
              label="6-digit code from the authenticator app"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              maxLength={12}
              value={appCode}
              onChange={(e) => setAppCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            />
            <FilledButton type="submit" busy={authBusy} busyLabel="Checking">
              Continue
            </FilledButton>
            <WordAction
              className="self-start"
              onClick={() => {
                setErrorMsg(null);
                startAgain();
              }}
            >
              Use another address
            </WordAction>
          </form>
        )}

        {signingIn && !appCodeNeeded && (
          <form noValidate className={column} onSubmit={submit(() => void handleVerifyOtp())}>
            {heading('Sign in')}
            <div>
              <Field
                label="Email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <WordAction busy={authBusy && !code} onClick={() => void handleSendOtp()}>
                {otpSent ? 'Send the code again' : 'Send code'}
              </WordAction>
            </div>
            <Field
              label="6-digit code from the email"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={12}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            />
            <FilledButton type="submit" busy={authBusy} busyLabel="Checking">
              Continue
            </FilledButton>
          </form>
        )}

        {step === 1 && (
          <form
            noValidate
            className={column}
            onSubmit={submit(() => {
              if (!clinicName.trim()) {
                setErrorMsg('Clinic name is required.');
                return;
              }
              goTo(2);
            })}
          >
            {heading('Your clinic', 1)}
            <Field
              label="Clinic name"
              value={clinicName}
              onChange={(e) => setClinicName(e.target.value)}
            />
            <Field label="City" value={city} onChange={(e) => setCity(e.target.value)} />
            <Field
              label="Clinic phone"
              type="tel"
              value={phoneDigits}
              onChange={(e) => setPhoneDigits(e.target.value)}
            />
            <Choice
              label="Type"
              value={practiceType}
              onChange={setPracticeType}
              options={[
                { value: 'solo', label: 'Solo practice' },
                { value: 'polyclinic', label: 'Polyclinic' },
                { value: 'specialty', label: 'Specialty' },
              ]}
            />
            <p>
              It opens when AnAtom has set its price and you have accepted the agreement. You can
              fill in its details now.
            </p>
            <p className="text-soma-muted">Records are kept in Mumbai.</p>
            <FilledButton type="submit">Continue</FilledButton>
            {me && (
              <WordAction
                className="self-start"
                onClick={() => {
                  setSettingUp(false);
                  setShowWorkspacePicker(me.memberships.length > 0);
                  goTo(0);
                }}
              >
                Back
              </WordAction>
            )}
          </form>
        )}

        {step === 2 && (
          <form
            noValidate
            className={column}
            onSubmit={submit(() => {
              if (!doctorComplete()) {
                setErrorMsg('Fill in all four, or skip this step.');
                return;
              }
              setDoctorSkipped(false);
              goTo(3);
            })}
          >
            {heading('The doctor', 2)}
            <Field
              label="Full name"
              value={doctorName}
              onChange={(e) => setDoctorName(e.target.value)}
            />
            <Field
              label="Qualifications"
              value={qualifications}
              onChange={(e) => setQualifications(e.target.value)}
            />
            <Field
              label="Registration number"
              value={regNumber}
              onChange={(e) => setRegNumber(e.target.value)}
            />
            <Field
              label="Medical council"
              value={council}
              onChange={(e) => setCouncil(e.target.value)}
            />
            <p className="text-soma-sm text-soma-muted">Add the signature later in Settings.</p>
            <FilledButton type="submit">Continue</FilledButton>
            <div className="flex justify-between">
              <WordAction onClick={() => goTo(1)}>Back</WordAction>
              <WordAction
                onClick={() => {
                  setDoctorSkipped(true);
                  goTo(3);
                }}
              >
                Skip
              </WordAction>
            </div>
          </form>
        )}

        {step === 3 && (
          <div className="mx-auto grid w-full max-w-[960px] items-start gap-8 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] print:block">
            <form
              noValidate
              className={`${column} print:hidden`}
              onSubmit={submit(() => void handleCompleteOnboarding())}
            >
              {heading('Your letterhead', 3)}
              <Choice
                label="Paper"
                value={paperMode}
                onChange={setPaperMode}
                options={[
                  { value: 'blank', label: 'Blank paper' },
                  { value: 'preprinted', label: 'Pre-printed letterhead' },
                ]}
              />
              <Choice
                label="Size"
                value={paperSize}
                onChange={setPaperSize}
                options={[
                  { value: 'A4', label: 'A4' },
                  { value: 'A5', label: 'A5' },
                ]}
              />
              <Field
                label="Top space, mm (12 to 64)"
                type="number"
                min={12}
                max={64}
                value={topMargin}
                onChange={(e) => setTopMargin(e.target.value)}
                onBlur={() => setTopMargin(String(topMarginMm))}
              />
              <Field
                label="Bottom space, mm (12 to 48)"
                type="number"
                min={12}
                max={48}
                value={bottomMargin}
                onChange={(e) => setBottomMargin(e.target.value)}
                onBlur={() => setBottomMargin(String(bottomMarginMm))}
              />
              <WordAction className="self-start" onClick={() => window.print()}>
                Test print
              </WordAction>
              <FilledButton type="submit" busy={submitting} busyLabel="Saving">
                Save my clinic
              </FilledButton>
              <WordAction className="self-start" onClick={() => goTo(2)}>
                Back
              </WordAction>
            </form>

            <section aria-label="Prescription preview">
              <div
                data-testid="rx-paper"
                className="flex min-h-[540px] flex-col justify-between break-words bg-white px-6"
                style={{ paddingTop: `${topMarginMm}px`, paddingBottom: `${bottomMarginMm}px` }}
              >
                <div>
                  {paperMode === 'blank' && (
                    <div data-testid="rx-header" className="flex justify-between gap-4 pb-3">
                      <div>
                        <h2 className="font-soma-head text-soma-h2 font-bold">
                          {clinicName || 'Clinic name'}
                        </h2>
                        <p className="text-soma-sm text-soma-muted">
                          {[city, formatE164FromDigits(phoneDigits)].filter(Boolean).join(', ')}
                        </p>
                      </div>
                      {!doctorSkipped && (
                        <div className="text-right">
                          <p className="font-semibold">{doctorName}</p>
                          <p className="text-soma-sm text-soma-muted">
                            {[qualifications, regNumber].filter(Boolean).join(', ')}
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                  <p className="border-y border-soma-row py-2">Sample patient, 48 M</p>
                  <p className="border-b border-soma-row py-3">
                    <strong className="font-semibold">Dolo 650</strong>, 1-1-1, after food, 5 days
                  </p>
                  <p className="border-b border-soma-row py-3">
                    <strong className="font-semibold">Azee 500</strong>, 1-0-0, after food, 3 days
                  </p>
                </div>
                <p className="pt-6 text-right">{doctorSkipped ? '' : doctorName}</p>
              </div>
              <p className="pt-2 text-soma-sm text-soma-muted print:hidden">
                Sample only, not a real patient.
              </p>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
