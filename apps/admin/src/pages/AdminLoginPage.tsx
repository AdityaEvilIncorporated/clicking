import { brand } from '@clinic-os/schemas';
import { useState, type FormEvent } from 'react';
import { Field, FilledButton, Logo, MessageLine, WordAction } from '@clinic-os/ui';
import { Problem } from '../components/bits';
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
    <div className="flex min-h-screen items-center justify-center bg-white p-4 font-soma text-soma-md text-soma-ink">
      <main className="flex w-full max-w-md flex-col gap-5 bg-soma-wash p-6">
        <div>
          <Logo size={40} />
          <h1 className="pt-2 text-[28px] font-bold leading-tight">Admin sign-in</h1>
          <p className="text-soma-muted">An emailed code, then your authenticator app.</p>
        </div>

        <Problem text={error} />

        {phase === 'email' && (
          <form onSubmit={(e) => void handleSendOtp(e)} className="flex flex-col gap-4">
            <Field
              label="Admin email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <FilledButton type="submit" busy={busy} busyLabel="Sending code">
              Send sign-in code
            </FilledButton>
          </form>
        )}

        {phase === 'otp' && (
          <form onSubmit={(e) => void handleVerifyOtp(e)} className="flex flex-col gap-4">
            <p>
              Enter the 6-digit code sent to <strong className="break-all">{email}</strong>.
            </p>
            {testCodeHint && <MessageLine lead="Dev test OTP:">{testCodeHint}</MessageLine>}
            <Field
              label="6-digit email code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
            />
            <FilledButton type="submit" busy={busy} busyLabel="Checking">
              Continue to 2FA
            </FilledButton>
            <WordAction
              onClick={() => {
                setPhase('email');
                setOtp('');
                setError(null);
              }}
            >
              Use a different email
            </WordAction>
          </form>
        )}

        {(phase === 'totp' || phase === 'enroll') && (
          <form onSubmit={(e) => void handleVerifyTotp(e)} className="flex flex-col gap-4">
            {enrollSecret && (
              <div className="bg-soma-band p-3">
                <p className="font-semibold">Set up an authenticator app (needed)</p>
                <p>Add this key to the app, then enter the 6-digit code it shows.</p>
                <p className="select-all break-all font-bold">{enrollSecret}</p>
              </div>
            )}
            {/* Signed in, but the last code is over 12 hours old. */}
            {phase === 'enroll' && !enrollSecret && (
              <p>It is time for a new code. Enter the one your authenticator app shows now.</p>
            )}
            <fieldset>
              <legend className="text-soma-sm text-soma-muted">6-digit authenticator code</legend>
              <div className="grid grid-cols-6 gap-3 tabular-nums">
                {totpDigits.map((digit, idx) => (
                  <input
                    key={idx}
                    id={`totp-digit-${idx}`}
                    aria-label={`Authenticator digit ${idx + 1}`}
                    inputMode="numeric"
                    maxLength={1}
                    value={digit}
                    onChange={(e) => updateDigit(idx, e.target.value)}
                    onPaste={(e) => {
                      e.preventDefault();
                      handlePasteTotp(e.clipboardData.getData('text'));
                    }}
                    className="min-h-[48px] w-full rounded-none border-0 border-b border-soma-field bg-transparent text-center text-soma-lg focus:border-soma-pen focus:shadow-[0_2px_0_#1D3FA8] focus:outline-none"
                  />
                ))}
              </div>
            </fieldset>
            <FilledButton type="submit" busy={busy} busyLabel="Checking">
              Sign in
            </FilledButton>
            {phase === 'enroll' && !enrollSecret && (
              <WordAction
                onClick={() => {
                  void signOutAdmin().then(() => {
                    setPhase('email');
                    setOtp('');
                    setError(null);
                  });
                }}
              >
                Start again with an emailed code
              </WordAction>
            )}
          </form>
        )}

        {phase === 'forbidden' && (
          <div className="flex flex-col gap-4">
            <MessageLine tone="danger" lead="No admin access.">
              This account cannot open the admin. Ask a Super Admin to invite this email.
            </MessageLine>
            <FilledButton
              onClick={() => {
                void signOutAdmin().then(() => {
                  setPhase('email');
                  setOtp('');
                  setError(null);
                });
              }}
            >
              Sign out and use another account
            </FilledButton>
          </div>
        )}

        <p className="text-soma-sm text-soma-muted">
          {brand.productLine}. Admin changes are recorded.
        </p>
      </main>
    </div>
  );
}
