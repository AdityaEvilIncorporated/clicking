import {
  AlertCircle,
  Building2,
  Loader2,
  Mail,
  Phone,
  Printer,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';
import { AppBootLoader, ClinicalToast, OfflineHairlineBar, cn } from '@clinic-os/ui';
import {
  authClient,
  completeOnboarding,
  fetchMe,
  selectWorkspace,
  sendWhatsAppOtp,
  type MeResponseDto,
  type WorkspaceMembershipDto,
} from '../lib/auth-client';

export type OnboardingStep = 0 | 1 | 2 | 3;

export interface AuthOnboardingPageProps {
  initialStep?: OnboardingStep;
  onNavigate?: (path: string) => void;
  /** Skips initial `/api/me` fetch in isolated unit/preview renders if true. */
  skipSessionCheck?: boolean;
}

const PROGRESS_WIDTHS: Record<OnboardingStep, string> = {
  0: '15%',
  1: '35%',
  2: '70%',
  3: '100%',
};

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
  const [channel, setChannel] = useState<'email' | 'whatsapp'>('email');
  const [email, setEmail] = useState('');
  const [phoneDigits, setPhoneDigits] = useState('98201 44120');
  const [otpSent, setOtpSent] = useState(false);
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [authBusy, setAuthBusy] = useState(false);
  const [me, setMe] = useState<MeResponseDto | null>(null);
  const [showWorkspacePicker, setShowWorkspacePicker] = useState(false);
  const otpRefs = useRef<(HTMLInputElement | null)[]>([]);

  // Step 1: Clinic details
  const [clinicName, setClinicName] = useState('Arogya Care Clinic');
  const [city, setCity] = useState('Bengaluru');
  const [dataRegion, setDataRegion] = useState<'ap-mumbai-1' | 'ap-hyderabad-1'>('ap-mumbai-1');
  const [practiceType, setPracticeType] = useState<'solo' | 'polyclinic' | 'specialty'>('solo');

  // Step 2: Doctor credentials
  const [doctorSkipped, setDoctorSkipped] = useState(false);
  const [doctorName, setDoctorName] = useState('Dr. Ananya Sharma');
  const [qualifications, setQualifications] = useState('MBBS, MD');
  const [regNumber, setRegNumber] = useState('KMC-48291');
  const [council, setCouncil] = useState('Karnataka Medical Council');
  const [signatureDataUrl, setSignatureDataUrl] = useState<string | null>(null);
  const [showDrawPad, setShowDrawPad] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef(false);

  // Step 3: Stationery & margins
  const [paperMode, setPaperMode] = useState<'blank' | 'preprinted'>('blank');
  const [paperSize, setPaperSize] = useState<'A4' | 'A5'>('A4');
  const [topMarginMm, setTopMarginMm] = useState(28);
  const [bottomMarginMm, setBottomMarginMm] = useState(24);
  const [submitting, setSubmitting] = useState(false);

  const navigate = (path: string) => {
    if (onNavigate) {
      onNavigate(path);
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
        if (account) {
          if (account.memberships.length > 0 && initialStep === 0) {
            setShowWorkspacePicker(true);
          } else if (initialStep === 0) {
            setStep(1);
          }
        }
      } catch {
        // Stay on login if session bootstrap fails; user can retry cleanly.
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialStep, skipSessionCheck]);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg((curr) => (curr === msg ? null : curr)), 3200);
  };

  const handleOtpInput = (idx: number, raw: string) => {
    const digit = raw.replace(/\D/g, '').slice(-1);
    setOtpDigits((prev) => {
      const next = [...prev];
      next[idx] = digit;
      return next;
    });
    if (digit && idx < 5) {
      otpRefs.current[idx + 1]?.focus();
    }
  };

  const handleOtpKeyDown = (idx: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !otpDigits[idx] && idx > 0) {
      otpRefs.current[idx - 1]?.focus();
    }
  };

  const handleOtpPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (pasted.length === 6) {
      e.preventDefault();
      setOtpDigits(pasted.split(''));
      otpRefs.current[5]?.focus();
    }
  };

  const handleSendOtp = async () => {
    setErrorMsg(null);
    setAuthBusy(true);
    try {
      if (channel === 'email') {
        const cleaned = email.trim().toLowerCase();
        if (!cleaned || !cleaned.includes('@')) {
          setErrorMsg('Enter a valid email address.');
          return;
        }
        const res = await authClient.emailOtp.sendVerificationOtp({
          email: cleaned,
          type: 'sign-in',
        });
        if (res.error) {
          setErrorMsg(res.error.message ?? 'Could not send email OTP.');
          return;
        }
        setOtpSent(true);
        showToast('6-digit OTP sent to your email.');
        setTimeout(() => otpRefs.current[0]?.focus(), 50);
      } else {
        const res = await sendWhatsAppOtp(phoneDigits);
        setOtpSent(true);
        showToast(
          res.status === 'stubbed'
            ? 'WhatsApp OTP preview triggered (WABA pending). Use Email OTP for live sign-in.'
            : '6-digit OTP sent on WhatsApp.',
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to send OTP right now.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleVerifyOtp = async () => {
    setErrorMsg(null);
    const code = otpDigits.join('');
    if (channel === 'whatsapp') {
      setErrorMsg(
        'WhatsApp OTP awaits Meta WABA verification. Switch to Email OTP above to sign in now.',
      );
      return;
    }
    const cleaned = email.trim().toLowerCase();
    if (!cleaned || !cleaned.includes('@')) {
      setErrorMsg('Enter your email address first.');
      return;
    }
    if (code.length !== 6) {
      setErrorMsg('Enter the 6-digit OTP code.');
      return;
    }
    setAuthBusy(true);
    try {
      const res = await authClient.signIn.emailOtp({
        email: cleaned,
        otp: code,
      });
      if (res.error) {
        setErrorMsg(res.error.message ?? 'Invalid or expired OTP.');
        return;
      }
      const account = await fetchMe();
      setMe(account);
      if (account && account.memberships.length > 0) {
        setShowWorkspacePicker(true);
      } else {
        setStep(1);
      }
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
      navigate('/reception');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not open clinic');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignatureUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 512 * 1024) {
      setErrorMsg('Signature image must be under 512 KB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setSignatureDataUrl(reader.result);
        setShowDrawPad(false);
        showToast('Signature attached');
      }
    };
    reader.readAsDataURL(file);
  };

  const saveDrawnSignature = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setSignatureDataUrl(canvas.toDataURL('image/png'));
    setShowDrawPad(false);
    showToast('Signature saved');
  };

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
  };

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

    const includeDoctor =
      !doctorSkipped && doctorName.trim().length > 0 && regNumber.trim().length > 0;

    setSubmitting(true);
    try {
      await completeOnboarding({
        clinic_name: trimmedClinic,
        city: city.trim() || null,
        state: null,
        data_region: dataRegion,
        practice_type: practiceType,
        phone: formatE164FromDigits(phoneDigits),
        doctor: includeDoctor
          ? {
              full_name: doctorName.trim(),
              registration_number: regNumber.trim(),
              council: council.trim() || 'State Medical Council',
              qualifications: parsedQuals.length > 0 ? parsedQuals : ['MBBS'],
              specialty: null,
              signature_url:
                signatureDataUrl && signatureDataUrl.startsWith('https://')
                  ? signatureDataUrl
                  : null,
            }
          : null,
        letterhead: {
          mode: paperMode,
          paper_size: paperSize,
          top_margin_mm: topMarginMm,
          bottom_margin_mm: bottomMarginMm,
        },
      });
      navigate('/reception');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save clinic setup.');
    } finally {
      setSubmitting(false);
    }
  };

  if (booting) {
    return <AppBootLoader label="Clinic OS" />;
  }

  return (
    <div className="min-h-screen bg-light-background text-light-on-background font-body flex flex-col">
      <OfflineHairlineBar offline={isOffline} />

      {/* Ultra-Quiet Top Bar with Step Progress (Stitch a1) */}
      <header className="h-[52px] bg-light-surface border-b border-light-outline-variant px-gutter-xl flex items-center justify-between">
        <div className="flex items-center gap-gutter-sm">
          <div className="w-7 h-7 rounded bg-light-primary text-light-on-primary flex items-center justify-center font-headline text-label-lg">
            C
          </div>
          <span className="font-title text-title-md text-light-on-surface">Clinic OS</span>
        </div>

        <div className="flex items-center gap-gutter-md">
          <div
            className="inline-flex items-center gap-gutter-xs"
            role="tablist"
            aria-label="Onboarding steps"
          >
            {(
              [
                [0, 'OTP Login'],
                [1, '1. Clinic'],
                [2, '2. Doctor'],
                [3, '3. Letterhead'],
              ] as const
            ).map(([idx, label]) => (
              <button
                key={idx}
                type="button"
                role="tab"
                aria-selected={step === idx}
                onClick={() => {
                  setShowWorkspacePicker(false);
                  setStep(idx);
                }}
                className={cn(
                  'px-gutter-sm py-gutter-xs rounded font-label text-label-sm transition-colors duration-state-change',
                  step === idx
                    ? 'bg-light-primary-container text-light-on-primary-container'
                    : 'text-light-on-surface-variant hover:bg-light-surface-container',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>

      {/* Step Progress Bar */}
      <div className="h-1 bg-light-surface-container w-full">
        <div
          className="h-full bg-light-primary transition-all duration-150"
          style={{ width: PROGRESS_WIDTHS[step] }}
        />
      </div>

      {/* Global inline error banner (only shown when an error exists) */}
      {errorMsg && (
        <div className="max-w-4xl w-full mx-auto px-gutter-xl pt-gutter-lg">
          <div
            role="alert"
            className="rounded-lg bg-safety-red-bg text-on-safety-red-bg border border-safety-red/20 px-gutter-lg py-gutter-md flex items-center gap-gutter-sm text-body-sm anim-surface-enter"
          >
            <AlertCircle className="w-4 h-4 shrink-0 text-safety-red" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        </div>
      )}

      {/* Workspace Picker (when user already belongs to 1+ clinics) */}
      {step === 0 && showWorkspacePicker && me && (
        <main className="flex-1 flex items-center justify-center p-gutter-xl">
          <section className="w-full max-w-lg bg-light-surface border border-light-outline-variant rounded-xl p-10 flex flex-col gap-gutter-lg shadow-card anim-surface-enter">
            <div>
              <span className="font-label text-label-sm text-light-primary">
                Signed in as {me.user.email}
              </span>
              <h1 className="font-headline text-headline-lg text-light-on-surface mt-gutter-xs">
                Choose a clinic workspace
              </h1>
            </div>
            <div className="flex flex-col gap-gutter-sm">
              {me.memberships.map((m) => (
                <button
                  key={m.clinic_id}
                  type="button"
                  disabled={authBusy}
                  onClick={() => void handlePickWorkspace(m)}
                  className="p-gutter-lg rounded-lg border border-light-outline-variant hover:border-light-primary text-left flex items-center justify-between transition-colors duration-state-change"
                >
                  <div className="flex items-center gap-gutter-md">
                    <div className="w-9 h-9 rounded-lg bg-light-primary-container text-light-on-primary-container flex items-center justify-center">
                      <Building2 className="w-4 h-4" aria-hidden="true" />
                    </div>
                    <div>
                      <p className="font-label text-label-lg text-light-on-surface">
                        {m.clinic_name}
                      </p>
                      <p className="font-body text-body-sm text-light-on-surface-variant capitalize">
                        {m.role}
                        {m.city ? ` · ${m.city}` : ''}
                      </p>
                    </div>
                  </div>
                  <span className="font-label text-label-sm text-light-primary">Open →</span>
                </button>
              ))}
            </div>
            <div className="pt-gutter-md border-t border-light-outline-variant flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  setShowWorkspacePicker(false);
                  setStep(1);
                }}
                className="font-label text-label-sm text-light-primary hover:underline"
              >
                + Set up a new clinic
              </button>
              <button
                type="button"
                onClick={() => {
                  void authClient.signOut().then(() => {
                    setMe(null);
                    setShowWorkspacePicker(false);
                    setOtpSent(false);
                    setOtpDigits(['', '', '', '', '', '']);
                  });
                }}
                className="font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface"
              >
                Sign out
              </button>
            </div>
          </section>
        </main>
      )}

      {/* STEP 0: Luminous Split OTP Login */}
      {step === 0 && !showWorkspacePicker && (
        <main className="flex-1 flex items-center justify-center p-gutter-xl">
          <div className="w-full max-w-4xl bg-light-surface border border-light-outline-variant rounded-xl overflow-hidden grid grid-cols-1 md:grid-cols-2 shadow-card anim-surface-enter">
            <div className="bg-light-surface-container-low border-r border-light-outline-variant p-10 flex flex-col justify-between gap-gutter-xl">
              <div className="flex flex-col gap-gutter-sm">
                <span className="font-label text-label-sm text-light-primary">Clinic OS</span>
                <h1 className="font-headline text-headline-lg text-light-on-surface">
                  Calm, 60-second clinic setup.
                </h1>
                <p className="font-body text-body-md text-light-on-surface-variant">
                  Start writing clean prescriptions immediately. Add reception, pharmacy, or lab
                  docks whenever you&apos;re ready.
                </p>
              </div>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Audio auto-deleted in 5 minutes · Hosted in India
              </p>
            </div>

            <div className="p-10 flex flex-col justify-center gap-gutter-lg">
              <div className="flex items-center justify-between gap-gutter-sm">
                <h2 className="font-headline text-headline-md text-light-on-surface">Sign in</h2>
                <div
                  role="group"
                  aria-label="Sign-in method"
                  className="inline-flex rounded-lg border border-light-outline-variant p-0.5 bg-light-surface-container-low"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setChannel('email');
                      setErrorMsg(null);
                    }}
                    className={cn(
                      'px-gutter-sm py-1 rounded-md font-label text-label-sm inline-flex items-center gap-1 transition-colors duration-state-change',
                      channel === 'email'
                        ? 'bg-light-surface text-light-on-surface shadow-sm'
                        : 'text-light-on-surface-variant',
                    )}
                  >
                    <Mail className="w-3.5 h-3.5" aria-hidden="true" />
                    Email
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setChannel('whatsapp');
                      setErrorMsg(null);
                    }}
                    className={cn(
                      'px-gutter-sm py-1 rounded-md font-label text-label-sm inline-flex items-center gap-1 transition-colors duration-state-change',
                      channel === 'whatsapp'
                        ? 'bg-light-surface text-light-on-surface shadow-sm'
                        : 'text-light-on-surface-variant',
                    )}
                  >
                    <Phone className="w-3.5 h-3.5" aria-hidden="true" />
                    +91
                  </button>
                </div>
              </div>

              {channel === 'email' ? (
                <label className="flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Email Address
                  </span>
                  <div className="flex gap-gutter-xs">
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="doctor@clinic.in"
                      className="flex-1 min-h-[44px] px-gutter-md rounded-lg border border-light-outline-variant font-body text-body-md focus:border-light-primary focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={authBusy}
                      onClick={() => void handleSendOtp()}
                      className="min-h-[44px] px-gutter-md rounded-lg border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container font-label text-label-sm text-light-on-surface whitespace-nowrap"
                    >
                      {otpSent ? 'Resend' : 'Send OTP'}
                    </button>
                  </div>
                </label>
              ) : (
                <label className="flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Mobile Number
                  </span>
                  <div className="flex items-center gap-gutter-xs">
                    <div className="flex-1 flex items-center border border-light-outline-variant rounded-lg overflow-hidden focus-within:border-light-primary">
                      <span className="px-gutter-md py-gutter-sm bg-light-surface-container-low font-mono text-mono-sm text-light-on-surface-variant border-r border-light-outline-variant">
                        +91
                      </span>
                      <input
                        type="tel"
                        value={phoneDigits}
                        onChange={(e) => setPhoneDigits(e.target.value)}
                        className="flex-1 min-h-[44px] px-gutter-md border-0 focus:ring-0 focus:outline-none font-body text-body-md tabular-nums"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={authBusy}
                      onClick={() => void handleSendOtp()}
                      className="min-h-[44px] px-gutter-md rounded-lg border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container font-label text-label-sm text-light-on-surface whitespace-nowrap"
                    >
                      Send OTP
                    </button>
                  </div>
                </label>
              )}

              <div className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  6-Digit Verification Code
                </span>
                <div className="grid grid-cols-6 gap-gutter-xs tabular-nums">
                  {otpDigits.map((val, idx) => (
                    <input
                      key={idx}
                      ref={(el) => {
                        otpRefs.current[idx] = el;
                      }}
                      type="text"
                      inputMode="numeric"
                      maxLength={1}
                      aria-label={`OTP digit ${idx + 1}`}
                      value={val}
                      onChange={(e) => handleOtpInput(idx, e.target.value)}
                      onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                      onPaste={idx === 0 ? handleOtpPaste : undefined}
                      className="min-h-[44px] text-center rounded-lg border border-light-outline-variant font-mono text-title-md focus:border-light-primary focus:outline-none"
                    />
                  ))}
                </div>
              </div>

              <button
                type="button"
                disabled={authBusy}
                onClick={() => void handleVerifyOtp()}
                className="min-h-[44px] w-full rounded-lg bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-lg inline-flex items-center justify-center gap-gutter-xs disabled:opacity-60 transition-colors duration-state-change"
              >
                {authBusy ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    Verifying…
                  </>
                ) : (
                  'Continue →'
                )}
              </button>
            </div>
          </div>
        </main>
      )}

      {/* STEP 1: Your Clinic (15s) */}
      {step === 1 && (
        <main className="flex-1 flex items-center justify-center p-gutter-xl">
          <section className="w-full max-w-xl bg-light-surface border border-light-outline-variant rounded-xl p-10 flex flex-col gap-gutter-xl shadow-card anim-surface-enter">
            <div>
              <span className="font-label text-label-sm text-light-primary">Step 1 of 3</span>
              <h1 className="font-headline text-headline-lg text-light-on-surface mt-gutter-xs">
                Tell us about your clinic
              </h1>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
              <label className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Clinic Name
                </span>
                <input
                  type="text"
                  value={clinicName}
                  onChange={(e) => setClinicName(e.target.value)}
                  className="min-h-[44px] px-gutter-md rounded-lg border border-light-outline-variant font-body text-body-md focus:border-light-primary focus:outline-none"
                />
              </label>
              <label className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant">City</span>
                <input
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="min-h-[44px] px-gutter-md rounded-lg border border-light-outline-variant font-body text-body-md focus:border-light-primary focus:outline-none"
                />
              </label>
              <label className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Clinic Phone (+91)
                </span>
                <input
                  type="tel"
                  value={phoneDigits}
                  onChange={(e) => setPhoneDigits(e.target.value)}
                  className="min-h-[44px] px-gutter-md rounded-lg border border-light-outline-variant font-body text-body-md tabular-nums focus:border-light-primary focus:outline-none"
                />
              </label>
              <label className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  India Data Residency
                </span>
                <select
                  value={dataRegion}
                  onChange={(e) =>
                    setDataRegion(e.target.value as 'ap-mumbai-1' | 'ap-hyderabad-1')
                  }
                  className="min-h-[44px] px-gutter-md rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-md focus:border-light-primary focus:outline-none"
                >
                  <option value="ap-mumbai-1">Mumbai (ap-mumbai-1)</option>
                  <option value="ap-hyderabad-1">Hyderabad (ap-hyderabad-1)</option>
                </select>
              </label>
            </div>

            <div className="flex flex-col gap-gutter-xs">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                Practice Type
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-gutter-sm">
                {(
                  [
                    ['solo', 'Solo Doctor', '1 consultation room'],
                    ['polyclinic', 'Polyclinic', '2–5 doctors'],
                    ['specialty', 'Specialty', 'Focused OPD'],
                  ] as const
                ).map(([key, title, sub]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setPracticeType(key)}
                    className={cn(
                      'p-gutter-md rounded-lg text-left transition-colors duration-state-change',
                      practiceType === key
                        ? 'border-2 border-light-primary bg-light-primary-container/25'
                        : 'border border-light-outline-variant hover:border-light-primary',
                    )}
                  >
                    <p className="font-label text-label-lg text-light-on-surface">{title}</p>
                    <p className="font-body text-body-sm text-light-on-surface-variant">{sub}</p>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex justify-end pt-gutter-md border-t border-light-outline-variant">
              <button
                type="button"
                onClick={() => {
                  if (!clinicName.trim()) {
                    setErrorMsg('Clinic name is required.');
                    return;
                  }
                  setErrorMsg(null);
                  setStep(2);
                }}
                className="min-h-[44px] px-gutter-xl rounded-lg bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-lg transition-colors duration-state-change"
              >
                Continue →
              </button>
            </div>
          </section>
        </main>
      )}

      {/* STEP 2: Doctor Credentials (20s) */}
      {step === 2 && (
        <main className="flex-1 flex items-center justify-center p-gutter-xl">
          <section className="w-full max-w-xl bg-light-surface border border-light-outline-variant rounded-xl p-10 flex flex-col gap-gutter-xl shadow-card anim-surface-enter">
            <div>
              <span className="font-label text-label-sm text-light-primary">Step 2 of 3</span>
              <h1 className="font-headline text-headline-lg text-light-on-surface mt-gutter-xs">
                Doctor credentials
              </h1>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
              <label className="flex flex-col gap-gutter-xs sm:col-span-2">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Full Name
                </span>
                <input
                  type="text"
                  value={doctorName}
                  onChange={(e) => {
                    setDoctorSkipped(false);
                    setDoctorName(e.target.value);
                  }}
                  className="min-h-[44px] px-gutter-md rounded-lg border border-light-outline-variant font-body text-body-md focus:border-light-primary focus:outline-none"
                />
              </label>
              <label className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Qualifications
                </span>
                <input
                  type="text"
                  value={qualifications}
                  onChange={(e) => setQualifications(e.target.value)}
                  className="min-h-[44px] px-gutter-md rounded-lg border border-light-outline-variant font-body text-body-md focus:border-light-primary focus:outline-none"
                />
              </label>
              <label className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  NMC / State Reg No.
                </span>
                <input
                  type="text"
                  value={regNumber}
                  onChange={(e) => setRegNumber(e.target.value)}
                  className="min-h-[44px] px-gutter-md rounded-lg border border-light-outline-variant font-mono text-mono-sm focus:border-light-primary focus:outline-none"
                />
              </label>
              <label className="flex flex-col gap-gutter-xs sm:col-span-2">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Medical Council
                </span>
                <input
                  type="text"
                  value={council}
                  onChange={(e) => setCouncil(e.target.value)}
                  className="min-h-[44px] px-gutter-md rounded-lg border border-light-outline-variant font-body text-body-md focus:border-light-primary focus:outline-none"
                />
              </label>
            </div>

            <div className="border border-dashed border-light-outline-variant rounded-lg p-gutter-lg flex flex-col gap-gutter-md bg-light-surface-container-low">
              <div className="flex items-center justify-between gap-gutter-md">
                <div>
                  <p className="font-label text-label-lg text-light-on-surface">Signature</p>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    {signatureDataUrl
                      ? 'Signature attached'
                      : `${doctorName || 'Doctor'} (Vector ready)`}
                  </p>
                </div>
                <div className="flex items-center gap-gutter-xs">
                  <button
                    type="button"
                    onClick={() => setShowDrawPad((v) => !v)}
                    className="min-h-[40px] px-gutter-md rounded-lg border border-light-outline-variant bg-light-surface font-label text-label-sm text-light-on-surface"
                  >
                    {showDrawPad ? 'Close pad' : 'Draw'}
                  </button>
                  <label className="min-h-[40px] px-gutter-md rounded-lg border border-light-outline-variant bg-light-surface font-label text-label-sm text-light-on-surface inline-flex items-center gap-1.5 cursor-pointer">
                    <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                    Upload
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/svg+xml"
                      onChange={handleSignatureUpload}
                      className="sr-only"
                    />
                  </label>
                </div>
              </div>

              {showDrawPad && (
                <div className="flex flex-col gap-gutter-xs">
                  <canvas
                    ref={canvasRef}
                    width={420}
                    height={110}
                    onPointerDown={(e) => {
                      const canvas = canvasRef.current;
                      const ctx = canvas?.getContext('2d');
                      if (!canvas || !ctx) return;
                      const rect = canvas.getBoundingClientRect();
                      isDrawingRef.current = true;
                      ctx.strokeStyle = '#0F766E';
                      ctx.lineWidth = 2;
                      ctx.lineCap = 'round';
                      ctx.beginPath();
                      ctx.moveTo(e.clientX - rect.left, e.clientY - rect.top);
                    }}
                    onPointerMove={(e) => {
                      if (!isDrawingRef.current) return;
                      const canvas = canvasRef.current;
                      const ctx = canvas?.getContext('2d');
                      if (!canvas || !ctx) return;
                      const rect = canvas.getBoundingClientRect();
                      ctx.lineTo(e.clientX - rect.left, e.clientY - rect.top);
                      ctx.stroke();
                    }}
                    onPointerUp={() => {
                      isDrawingRef.current = false;
                    }}
                    className="w-full h-[110px] rounded bg-light-surface border border-light-outline-variant touch-none cursor-crosshair"
                  />
                  <div className="flex justify-end gap-gutter-xs">
                    <button
                      type="button"
                      onClick={clearCanvas}
                      className="px-gutter-sm py-1 rounded font-label text-label-sm text-light-on-surface-variant"
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      onClick={saveDrawnSignature}
                      className="px-gutter-md py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm"
                    >
                      Save signature
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between pt-gutter-md border-t border-light-outline-variant">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="font-label text-label-lg text-light-on-surface-variant hover:text-light-on-surface"
              >
                ← Back
              </button>
              <div className="flex items-center gap-gutter-md">
                <button
                  type="button"
                  onClick={() => {
                    setDoctorSkipped(true);
                    setStep(3);
                  }}
                  className="font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface"
                >
                  Skip
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDoctorSkipped(false);
                    setStep(3);
                  }}
                  className="min-h-[44px] px-gutter-xl rounded-lg bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-lg transition-colors duration-state-change"
                >
                  Preview Prescription →
                </button>
              </div>
            </div>
          </section>
        </main>
      )}

      {/* STEP 3 (DEFAULT HERO): Live Prescription Preview & Stationery (25s) */}
      {step === 3 && (
        <main className="flex-1 max-w-6xl mx-auto w-full p-gutter-xl grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-center">
          {/* Left Controls */}
          <section className="lg:col-span-5 bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col gap-gutter-xl shadow-card anim-surface-enter">
            <div>
              <span className="font-label text-label-sm text-light-primary">Step 3 of 3</span>
              <h1 className="font-headline text-headline-lg text-light-on-surface mt-gutter-xs">
                Your prescription stationery
              </h1>
              <p className="font-body text-body-sm text-light-on-surface-variant mt-gutter-xs">
                Tune spacing once. You can adjust this anytime in Settings.
              </p>
            </div>

            <div className="flex flex-col gap-gutter-xs">
              <div className="flex items-center justify-between">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Paper Format
                </span>
                <div className="inline-flex rounded border border-light-outline-variant overflow-hidden">
                  {(['A4', 'A5'] as const).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => setPaperSize(sz)}
                      className={cn(
                        'px-gutter-sm py-0.5 font-mono text-mono-sm',
                        paperSize === sz
                          ? 'bg-light-primary-container text-light-on-primary-container'
                          : 'bg-light-surface text-light-on-surface-variant',
                      )}
                    >
                      {sz}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-gutter-sm">
                <button
                  type="button"
                  onClick={() => setPaperMode('blank')}
                  className={cn(
                    'min-h-[44px] px-gutter-md rounded-lg font-label text-label-sm transition-colors duration-state-change',
                    paperMode === 'blank'
                      ? 'border-2 border-light-primary bg-light-primary-container/25 text-light-on-surface'
                      : 'border border-light-outline-variant bg-light-surface text-light-on-surface-variant',
                  )}
                >
                  Blank A4 / A5
                </button>
                <button
                  type="button"
                  onClick={() => setPaperMode('preprinted')}
                  className={cn(
                    'min-h-[44px] px-gutter-md rounded-lg font-label text-label-sm transition-colors duration-state-change',
                    paperMode === 'preprinted'
                      ? 'border-2 border-light-primary bg-light-primary-container/25 text-light-on-surface'
                      : 'border border-light-outline-variant bg-light-surface text-light-on-surface-variant',
                  )}
                >
                  Pre-Printed Letterhead
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-gutter-md tabular-nums">
              <label className="flex flex-col gap-gutter-xs">
                <div className="flex justify-between font-label text-label-sm">
                  <span className="text-light-on-surface-variant">Top Spacing</span>
                  <span className="text-light-on-surface">{topMarginMm} mm</span>
                </div>
                <input
                  type="range"
                  min={12}
                  max={64}
                  value={topMarginMm}
                  onChange={(e) => setTopMarginMm(Number(e.target.value))}
                  className="accent-light-primary"
                />
              </label>
              <label className="flex flex-col gap-gutter-xs">
                <div className="flex justify-between font-label text-label-sm">
                  <span className="text-light-on-surface-variant">Bottom Signature Margin</span>
                  <span className="text-light-on-surface">{bottomMarginMm} mm</span>
                </div>
                <input
                  type="range"
                  min={12}
                  max={48}
                  value={bottomMarginMm}
                  onChange={(e) => setBottomMarginMm(Number(e.target.value))}
                  className="accent-light-primary"
                />
              </label>
            </div>

            <div className="flex items-center justify-between pt-gutter-md border-t border-light-outline-variant">
              <button
                type="button"
                onClick={() => {
                  if (typeof window !== 'undefined' && typeof window.print === 'function') {
                    window.print();
                  }
                }}
                className="font-label text-label-sm text-light-on-surface-variant hover:text-light-on-surface inline-flex items-center gap-1.5"
              >
                <Printer className="w-4 h-4" aria-hidden="true" />
                Test Print
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleCompleteOnboarding()}
                className="min-h-[44px] px-gutter-xl rounded-lg bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-lg inline-flex items-center gap-gutter-xs disabled:opacity-60 transition-colors duration-state-change"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    Opening…
                  </>
                ) : (
                  'Open My Clinic →'
                )}
              </button>
            </div>
          </section>

          {/* Right Live A4 Prescription Preview */}
          <section className="lg:col-span-7 bg-light-surface-container rounded-xl p-gutter-xl flex justify-center border border-light-outline-variant">
            <div
              data-testid="rx-paper"
              className="w-full max-w-lg bg-light-surface border border-light-outline-variant rounded-lg p-8 flex flex-col justify-between min-h-[540px] shadow-card"
              style={{ paddingTop: `${topMarginMm}px`, paddingBottom: `${bottomMarginMm}px` }}
            >
              <div className="flex flex-col gap-gutter-lg">
                {/* Clinic Header (Hidden when Pre-Printed) */}
                {paperMode === 'blank' && (
                  <div
                    data-testid="rx-header"
                    className="border-b border-light-outline-variant pb-gutter-md flex items-start justify-between"
                  >
                    <div>
                      <h2 className="font-headline text-title-md text-light-on-surface">
                        {clinicName || 'Arogya Care Clinic'}
                      </h2>
                      <p className="font-body text-body-sm text-light-on-surface-variant">
                        {city || 'Bengaluru'} ·{' '}
                        {formatE164FromDigits(phoneDigits) ?? '+91 98201 44120'}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-label text-label-lg text-light-on-surface">
                        {doctorName || 'Dr. Ananya Sharma'}
                      </p>
                      <p className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
                        {qualifications || 'MBBS, MD'} · {regNumber || 'KMC-48291'}
                      </p>
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between text-body-sm text-light-on-surface-variant border-b border-light-outline-variant pb-gutter-sm tabular-nums">
                  <span className="font-label text-light-on-surface">Ramesh Verma · 48M</span>
                  <span>20 Dec 2026</span>
                </div>

                <div className="flex flex-col gap-gutter-md">
                  <p className="font-label text-label-sm text-light-on-surface-variant">Rx</p>
                  <div className="flex items-baseline justify-between gap-gutter-md border-b border-light-outline-variant/60 pb-gutter-sm tabular-nums">
                    <div>
                      <p className="font-label text-label-lg text-light-on-surface">
                        1. Dolo 650 Tab
                      </p>
                      <p className="font-body text-body-sm text-light-on-surface-variant">
                        Paracetamol 650 mg
                      </p>
                    </div>
                    <p className="font-body text-body-sm text-light-on-surface whitespace-nowrap">
                      1-1-1 · After food · 5 days
                    </p>
                  </div>
                  <div className="flex items-baseline justify-between gap-gutter-md border-b border-light-outline-variant/60 pb-gutter-sm tabular-nums">
                    <div>
                      <p className="font-label text-label-lg text-light-on-surface">
                        2. Azee 500 Tab
                      </p>
                      <p className="font-body text-body-sm text-light-on-surface-variant">
                        Azithromycin 500 mg
                      </p>
                    </div>
                    <p className="font-body text-body-sm text-light-on-surface whitespace-nowrap">
                      1-0-0 · After food · 3 days
                    </p>
                  </div>
                </div>
              </div>

              <div className="pt-gutter-lg border-t border-light-outline-variant flex items-end justify-between">
                <span className="font-body text-body-sm text-light-on-surface-variant">
                  Review after 5 days
                </span>
                <div className="text-right">
                  {signatureDataUrl ? (
                    <img
                      src={signatureDataUrl}
                      alt="Doctor signature"
                      className="h-8 ml-auto object-contain"
                    />
                  ) : (
                    <p className="font-title text-title-md text-light-primary italic">
                      {doctorName.replace(/^Dr\.\s*/i, '') || 'Ananya Sharma'}
                    </p>
                  )}
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    {doctorName || 'Dr. Ananya Sharma'}
                  </p>
                </div>
              </div>
            </div>
          </section>
        </main>
      )}

      <ClinicalToast
        visible={Boolean(toastMsg)}
        message={toastMsg ?? ''}
        onDismiss={() => setToastMsg(null)}
      />

      {/* Subtle footer note when signed in */}
      {me && step > 0 && (
        <footer className="px-gutter-xl py-gutter-md text-center font-body text-body-sm text-light-on-surface-variant flex items-center justify-center gap-gutter-xs">
          <ShieldCheck className="w-3.5 h-3.5 text-clinical-teal" aria-hidden="true" />
          <span>Signed in as {me.user.email}</span>
        </footer>
      )}
    </div>
  );
}
