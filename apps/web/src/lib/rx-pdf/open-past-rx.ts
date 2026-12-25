export interface OpenPastRxPdfOptions {
  prescriptionId: string;
  version: number;
  fallback?: () => Promise<Blob>;
}

/**
 * Opens an older approved prescription's PDF in a new tab: fetches `/api/rx/:id/pdf` first, and
 * falls back to generating the PDF in the browser if the server returns 404.
 */
export async function openPastRxPdf(opts: OpenPastRxPdfOptions): Promise<void> {
  const tab = typeof window !== 'undefined' ? window.open('', '_blank') : null;
  try {
    const res = await fetch(`/api/rx/${encodeURIComponent(opts.prescriptionId)}/pdf`, {
      credentials: 'include',
    });
    let blob: Blob;
    if (res.ok) {
      blob = await res.blob();
    } else if (res.status === 404 && opts.fallback) {
      blob = await opts.fallback();
    } else {
      throw new Error('Could not open this prescription PDF.');
    }

    const url = URL.createObjectURL(blob);
    if (tab && !tab.closed) {
      tab.opener = null;
      tab.location.href = url;
    } else if (typeof document !== 'undefined') {
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.download = `prescription-v${opts.version}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    if (typeof window !== 'undefined') {
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
  } catch (err) {
    if (tab && !tab.closed) tab.close();
    throw err;
  }
}
