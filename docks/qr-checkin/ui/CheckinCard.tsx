import { Check, Copy, ExternalLink, Printer, Smartphone } from 'lucide-react';
import { useState } from 'react';
import type { CheckinLinkState } from './checkin-link';
import { QrCode } from './QrCode';

const secondaryButton =
  'min-h-[40px] px-gutter-md rounded border border-light-outline-variant bg-light-surface text-light-on-surface hover:bg-light-surface-container font-label text-label-sm inline-flex items-center gap-gutter-xs disabled:opacity-50';

export function CheckinActions({ link }: { link: CheckinLinkState }) {
  const [copied, setCopied] = useState(false);

  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="flex items-center gap-gutter-sm print:hidden">
      <button
        type="button"
        disabled={link.status !== 'ready'}
        onClick={() => link.status === 'ready' && void copyLink(link.url)}
        className={secondaryButton}
      >
        {copied ? (
          <Check className="w-4 h-4 text-safety-green" aria-hidden="true" />
        ) : (
          <Copy className="w-4 h-4" aria-hidden="true" />
        )}
        {copied ? 'Link copied' : 'Copy Check-In Link'}
      </button>
      <button
        type="button"
        disabled={link.status !== 'ready'}
        onClick={() => window.print()}
        className="min-h-[40px] px-gutter-md rounded bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm inline-flex items-center gap-gutter-xs disabled:opacity-50"
      >
        <Printer className="w-4 h-4" aria-hidden="true" />
        Print Desk QR
      </button>
    </div>
  );
}

export function CheckinCard({ link, onRetry }: { link: CheckinLinkState; onRetry: () => void }) {
  return (
    <article className="lg:col-span-5 bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col items-center text-center gap-gutter-md">
      {link.status === 'loading' && (
        <p className="font-body text-body-sm text-light-on-surface-variant">
          Loading your check-in link…
        </p>
      )}
      {link.status === 'failed' && (
        <>
          <p role="alert" className="font-body text-body-sm text-light-on-surface">
            Your clinic’s check-in link could not be loaded, so printing is off. Try again. If it
            keeps failing, contact support.
          </p>
          <button type="button" onClick={onRetry} className={secondaryButton}>
            Try again
          </button>
        </>
      )}
      {link.status === 'ready' && (
        <>
          <span className="font-label text-label-sm text-light-primary uppercase tracking-wider">
            {link.clinicName}
          </span>
          <h2 className="font-headline text-headline-md text-light-on-surface">Scan to Check In</h2>
          <QrCode value={link.url} className="w-56 h-56 rounded-xl border-2 border-light-primary" />
          <p className="font-mono text-mono-sm text-light-on-surface-variant break-all">
            {link.url}
          </p>
          <div className="flex flex-wrap justify-center gap-gutter-xs">
            {link.symptomChips.map((chip) => (
              <span
                key={chip}
                className="px-gutter-sm py-1 rounded bg-light-surface-container text-light-on-surface-variant font-label text-label-sm"
              >
                {chip}
              </span>
            ))}
          </div>
          <a
            href={link.url}
            target="_blank"
            rel="noreferrer"
            className="mt-gutter-xs font-label text-label-sm text-light-primary hover:underline inline-flex items-center gap-1 print:hidden"
          >
            <Smartphone className="w-4 h-4" aria-hidden="true" />
            Open Mobile Form
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
          </a>
        </>
      )}
    </article>
  );
}
