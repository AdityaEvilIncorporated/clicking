// Admin sign-in: email code, authenticator code, session check and sign-out.
import { requestJson } from './client';

export async function getAdminWhoAmI(): Promise<{
  ok: true;
  userId: string;
  twoFactor: boolean;
}> {
  return requestJson('/api/admin/whoami', { method: 'GET' });
}

export async function sendAdminEmailOtp(email: string): Promise<void> {
  await requestJson('/api/auth/email-otp/send-verification-otp', {
    method: 'POST',
    body: JSON.stringify({ email, type: 'sign-in' }),
  });
}

export async function signInAdminEmailOtp(
  email: string,
  otp: string,
): Promise<{ twoFactorRedirect?: boolean }> {
  return requestJson('/api/auth/sign-in/email-otp', {
    method: 'POST',
    body: JSON.stringify({ email, otp }),
  });
}

export async function enableAdminTwoFactor(): Promise<{ totpURI: string; backupCodes?: string[] }> {
  return requestJson('/api/auth/two-factor/enable', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function verifyAdminTotp(code: string): Promise<void> {
  await requestJson('/api/auth/two-factor/verify-totp', {
    method: 'POST',
    body: JSON.stringify({ code }),
  });
}

export async function signOutAdmin(): Promise<void> {
  await fetch('/api/auth/sign-out', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  }).catch(() => undefined);
}

/** The code of a test build. A published site never asks: the address would stand in the server's log. */
export async function fetchTestOtp(email: string): Promise<string | null> {
  if (!import.meta.env.DEV) return null;
  try {
    const res = await requestJson<{ ok: boolean; otp?: string }>(
      `/api/auth/test-otp?channel=email&recipient=${encodeURIComponent(email)}`,
      { method: 'GET' },
    );
    return res.otp ?? null;
  } catch {
    return null;
  }
}
