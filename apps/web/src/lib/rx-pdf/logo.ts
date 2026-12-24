// The clinic's logo for the PDF. A prescription never waits for it: if it can't be had quickly,
// the page is printed without it.
const WAIT_MS = 3000;
/** Printed about 32 pt high, so a few hundred pixels are plenty and keep the shared file small. */
const MAX_SIDE_PX = 320;

export async function fetchLogoDataUrl(url: string | null | undefined): Promise<string | null> {
  if (!url || !url.startsWith('/api/settings/logo?')) return null;
  if (typeof fetch !== 'function' || typeof createImageBitmap !== 'function') return null;
  const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), WAIT_MS));
  const load = async () => {
    const res = await fetch(url, {
      credentials: 'include',
      signal: AbortSignal.timeout(WAIT_MS),
    });
    if (!res.ok) return null;
    const image = await createImageBitmap(await res.blob());
    const scale = Math.min(1, MAX_SIDE_PX / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    // The PDF library reads PNG and JPEG only; a WebP logo becomes PNG here.
    return canvas.toDataURL('image/png');
  };
  return Promise.race([load().catch(() => null), late]);
}
