// The clinic's logo: uploaded by the owner, printed on the letterhead of blank paper.
export const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
export const MAX_LOGO_BYTES = 512 * 1024;

async function reply(res: Response, fallback: string): Promise<{ logo_url?: string }> {
  const body = (await res.json().catch(() => ({}))) as { error?: string; logo_url?: string };
  if (!res.ok) throw new Error(body.error ?? fallback);
  return body;
}

export async function uploadLogoFile(file: File): Promise<string> {
  if (!LOGO_TYPES.includes(file.type)) throw new Error('Logo must be PNG, JPEG or WebP');
  if (file.size > MAX_LOGO_BYTES) throw new Error('Logo image must be 512 KB or smaller');
  const res = await fetch('/api/settings/logo', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': file.type },
    body: file,
  });
  const { logo_url } = await reply(res, 'Could not upload the logo');
  return logo_url ?? '';
}

export async function removeLogoFile(): Promise<void> {
  const res = await fetch('/api/settings/logo', { method: 'DELETE', credentials: 'include' });
  await reply(res, 'Could not remove the logo');
}
