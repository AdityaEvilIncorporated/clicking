import type { RxPdfInput } from './types';

/**
 * Lazy-loads `@react-pdf/renderer` and generates an A4/A5 prescription PDF entirely in the browser
 * (AGENTS A1.4: zero server CPU, zero upfront bundle bloat).
 */
export async function generateRxPdfBlob(input: RxPdfInput): Promise<Blob> {
  const { generateRxPdfBlob: renderPdfBlob } = await import('./document');
  return renderPdfBlob(input);
}

/** Converts a PDF Blob into a raw base64 string for `POST /api/rx/:prescriptionId/share`. */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/** 1-click browser print helper using a hidden same-origin iframe (cleans up object URL after). */
export function printRxPdf(blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.visibility = 'hidden';
  iframe.src = url;

  const cleanup = () => {
    window.setTimeout(() => {
      iframe.remove();
      URL.revokeObjectURL(url);
    }, 60_000);
  };

  iframe.addEventListener('load', () => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      cleanup();
    }
  });

  document.body.appendChild(iframe);
}
