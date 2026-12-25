/**
 * The public site's origin, where patients and waiting-room screens open their pages without signing
 * in. It is another address than the staff app's, so the API is told it (PUBLIC_ORIGIN) and no page
 * guesses it from its own. Null when it is not set or not usable. Plain http only on this machine.
 */
export function publicSiteOrigin(raw: string | undefined): string | null {
  const url = URL.parse(raw?.trim() ?? '');
  if (!url) return null;
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  return url.protocol === 'https:' || (local && url.protocol === 'http:') ? url.origin : null;
}
