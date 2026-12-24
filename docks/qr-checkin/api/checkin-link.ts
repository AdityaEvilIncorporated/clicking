/**
 * The address the desk QR code holds. The public site is a different origin from the staff app, so
 * the Worker is told it (PUBLIC_ORIGIN) instead of the page guessing from its own address.
 */
export function checkinBaseUrl(publicOrigin: string | undefined): string | null {
  const raw = publicOrigin?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  // Plain http only for local development: a patient's phone must not send details unencrypted.
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
  return `${url.origin}/p/checkin`;
}
