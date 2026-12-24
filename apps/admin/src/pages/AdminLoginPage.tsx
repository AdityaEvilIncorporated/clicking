import { useState, type FormEvent } from 'react';
import { ShieldCheck, KeyRound } from 'lucide-react';
import {
  ApiClientError,
  enableAdminTwoFactor,
  fetchTestOtp,
  loadAdminLevel,
  sendAdminEmailOtp,
  signInAdminEmailOtp,
  signOutAdmin,
  verifyAdminTotp,
  type AdminLevel,
} from '../lib/admin-api';

export type LoginPhase = 'email' | 'otp' | 'totp' | 'enroll' | 'forbidden';

export interface AdminLoginPageProps {
  initialPhase?: LoginPhase;
  onAuthenticated: (level: AdminLevel) => void;
}

export function AdminLoginPage({ initialPhase = 'email', onAuthenticated }: AdminLoginPageProps) {
  const [phase, setPhase] = useState<LoginPhase>(initialPhase);
  const [email, setEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [totpDigits, setTotpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [enrollUri, setEnrollUri] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testCodeHint, setTestCodeHint] = useState<string | null>(null);

  const totpCode = totpDigits.join('');

  async function handleSendOtp(e: FormEvent) {
    e.preventDefault();
    const cleaned = email.trim().toLowerCase();
    if (!cleaned) {
      setError('Enter your admin email address');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await sendAdminEmailOtp(cleaned);
      const hint = await fetchTestOtp(cleaned);
      setTestCodeHint(hint);
      setPhase('otp');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send sign-in code');
    } finally {
      setBusy(false);
    }
  }

  async function verifyAdminGate() {
    try {
      onAuthenticated(await loadAdminLevel());
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'TWO_FACTOR_REQUIRED') {
        const res = await enableAdminTwoFactor();
        setEnrollUri(res.totpURI);
        setTotpDigits(['', '', '', '', '', '']);
        setPhase('enroll');
        return;
      }
      if (err instanceof ApiClientError && err.code === 'FORBIDDEN') {
        setPhase('forbidden');
        return;
      }
      throw err;
    }
  }

  async function handleVerifyOtp(e: FormEvent) {
    e.preventDefault();
    const cleanedEmail = email.trim().toLowerCase();
    const cleanedOtp = otp.trim();
    if (cleanedOtp.length !== 6) {
      setError('Enter the 6-digit email verification code');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await signInAdminEmailOtp(cleanedEmail, cleanedOtp);
      if (res.twoFactorRedirect) {
        setTotpDigits(['', '', '', '', '', '']);
        setPhase('totp');
        return;
      }
      await verifyAdminGate();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid verification code');
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyTotp(e: FormEvent) {
    e.preventDefault();
    if (totpCode.length !== 6) {
      setError('Enter all 6 digits from your authenticator app');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await verifyAdminTotp(totpCode);
      await verifyAdminGate();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid authenticator code');
    } finally {
      setBusy(false);
    }
  }

  function updateDigit(idx: number, value: string) {
    const clean = value.replace(/\D/g, '').slice(-1);
    const next = [...totpDigits];
    next[idx] = clean;
    setTotpDigits(next);
    if (clean && idx < 5 && typeof document !== 'undefined') {
      const el = document.getElementById(`totp-digit-${idx + 1}`);
      el?.focus();
    }
  }

  function handlePasteTotp(raw: string) {
    const digits = raw.replace(/\D/g, '').slice(0, 6).split('');
    if (digits.length === 0) return;
    const next = Array.from({ length: 6 }, (_, i) => digits[i] ?? '');
    setTotpDigits(next);
  }

  const enrollSecret = enrollUri
    ? (() => {
        try {
          return new URL(enrollUri).searchParams.get('secret');
        } catch {
          return null;
        }
      })()
    : null;

  return (
    <div className="bg-dark-background text-dark-on-background font-body min-h-screen flex items-center justify-center p-gutter-xl">
      <main className="w-full max-w-md bg-obsidian border border-dark-surface rounded-xl p-10 flex flex-col gap-gutter-xl">
        <div className="flex items-center gap-gutter-sm">
          <div className="w-8 h-8 rounded bg-clinical-teal text-light-on-primary flex items-center justify-center font-headline text-label-lg">
            C
          </div>
          <div>
            <h1 className="font-title text-title-md text-dark-on-surface">
              Clinic OS · Super Admin
            </h1>
            <p className="font-body text-body-sm text-dark-outline">Mandatory TOTP verification</p>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="px-gutter-md py-gutter-sm rounded-lg bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm"
          >
            {error}
          </div>
        )}

        {phase === 'email' && (
          <form onSubmit={(e) => void handleSendOtp(e)} className="flex flex-col gap-gutter-md">
            <label className="flex flex-col gap-gutter-xs">
              <span className="font-label text-label-sm text-dark-on-surface-variant">
                Admin Email
              </span>
              <input
                type="email"
                required
                autoComplete="email"
                placeholder="ops@clinicos.in"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="min-h-[44px] px-gutter-md rounded-lg border border-dark-outline-variant bg-dark-surface text-dark-on-surface font-body text-body-md focus:border-clinical-teal focus:ring-1 focus:ring-clinical-teal"
              />
            </label>

            <button
              type="submit"
              disabled={busy}
              className="mt-gutter-sm min-h-[44px] w-full rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-lg transition-colors duration-state-change disabled:opacity-60"
            >
              {busy ? 'Sending code…' : 'Send Sign-In Code'}
            </button>
          </form>
        )}

        {phase === 'otp' && (
          <form onSubmit={(e) => void handleVerifyOtp(e)} className="flex flex-col gap-gutter-md">
            <p className="font-body text-body-sm text-dark-on-surface-variant">
              Enter the 6-digit code sent to <span className="font-mono">{email}</span>.
            </p>

            {testCodeHint && (
              <p className="font-mono text-mono-sm text-dark-primary">
                Dev test OTP: {testCodeHint}
              </p>
            )}

            <label className="flex flex-col gap-gutter-xs">
              <span className="font-label text-label-sm text-dark-on-surface-variant">
                6-Digit Email Code
              </span>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                placeholder="000000"
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                className="min-h-[44px] px-gutter-md rounded-lg border border-dark-outline-variant bg-dark-surface text-dark-on-surface font-mono text-title-md tracking-widest tabular-nums focus:border-clinical-teal focus:ring-1 focus:ring-clinical-teal"
              />
            </label>

            <button
              type="submit"
              disabled={busy}
              className="mt-gutter-sm min-h-[44px] w-full rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-lg transition-colors duration-state-change disabled:opacity-60"
            >
              {busy ? 'Verifying…' : 'Continue to 2FA'}
            </button>

            <button
              type="button"
              onClick={() => {
                setPhase('email');
                setOtp('');
                setError(null);
              }}
              className="font-label text-label-sm text-dark-outline hover:text-dark-on-surface"
            >
              Use a different email
            </button>
          </form>
        )}

        {(phase === 'totp' || phase === 'enroll') && (
          <form onSubmit={(e) => void handleVerifyTotp(e)} className="flex flex-col gap-gutter-md">
            {phase === 'enroll' && (
              <div className="p-gutter-md rounded-lg bg-dark-surface border border-dark-outline-variant flex flex-col gap-gutter-xs">
                <div className="flex items-center gap-gutter-xs text-dark-primary font-label text-label-sm">
                  <KeyRound className="w-4 h-4" aria-hidden="true" />
                  <span>Set up Authenticator App (Required)</span>
                </div>
                <p className="font-body text-body-sm text-dark-on-surface-variant">
                  Add this key to your authenticator app, then enter the 6-digit code below.
                </p>
                {enrollSecret && (
                  <p className="font-mono text-mono-sm text-dark-on-surface break-all select-all">
                    {enrollSecret}
                  </p>
                )}
              </div>
            )}

            <div className="flex flex-col gap-gutter-xs">
              <span className="font-label text-label-sm text-dark-on-surface-variant">
                6-Digit Authenticator Code
              </span>
              <div className="grid grid-cols-6 gap-gutter-sm tabular-nums">
                {totpDigits.map((digit, idx) => (
                  <input
                    key={idx}
                    id={`totp-digit-${idx}`}
                    aria-label={`Authenticator digit ${idx + 1}`}
                    type="text"
                    inputMode="numeric"
                    maxLength={1}
                    value={digit}
                    onChange={(e) => updateDigit(idx, e.target.value)}
                    onPaste={(e) => {
                      e.preventDefault();
                      handlePasteTotp(e.clipboardData.getData('text'));
                    }}
                    className="min-h-[48px] text-center rounded-lg border border-dark-outline-variant bg-dark-surface text-dark-on-surface font-mono text-title-md focus:border-clinical-teal"
                  />
                ))}
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="mt-gutter-sm min-h-[44px] w-full rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-lg transition-colors duration-state-change disabled:opacity-60"
            >
              {busy ? 'Verifying…' : 'Verify & Sign In'}
            </button>
          </form>
        )}

        {phase === 'forbidden' && (
          <div className="flex flex-col gap-gutter-md">
            <div className="p-gutter-md rounded-lg bg-dark-surface border border-dark-outline-variant flex items-start gap-gutter-sm">
              <ShieldCheck className="w-5 h-5 text-dark-error shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <p className="font-label text-label-lg text-dark-on-surface">No admin access</p>
                <p className="font-body text-body-sm text-dark-on-surface-variant">
                  This account cannot open the admin. Ask a Super Admin to invite this email.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                void signOutAdmin().then(() => {
                  setPhase('email');
                  setOtp('');
                  setError(null);
                });
              }}
              className="min-h-[44px] w-full rounded-lg border border-dark-outline-variant text-dark-on-surface hover:bg-dark-surface font-label text-label-sm"
            >
              Sign out &amp; switch account
            </button>
          </div>
        )}

        <p className="font-body text-body-sm text-dark-outline text-center">
          All admin sessions are logged under DPDP audit policy.
        </p>
      </main>
    </div>
  );
}
