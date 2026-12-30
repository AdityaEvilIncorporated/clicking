import { FilledButton, WordAction } from '@clinic-os/ui';
import { useState } from 'react';
import type { CheckinLinkState } from './checkin-link';
import { QrCode } from './QrCode';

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
    <div className="flex flex-wrap items-center gap-6 print:hidden">
      <WordAction
        disabled={link.status !== 'ready'}
        onClick={() => link.status === 'ready' && void copyLink(link.url)}
      >
        {copied ? 'Link copied' : 'Copy check-in link'}
      </WordAction>
      <FilledButton disabled={link.status !== 'ready'} onClick={() => window.print()}>
        Print desk QR
      </FilledButton>
    </div>
  );
}

export function CheckinCard({ link, onRetry }: { link: CheckinLinkState; onRetry: () => void }) {
  return (
    <article className="flex min-w-0 flex-col items-start gap-3 bg-soma-wash p-5 lg:w-[360px] lg:shrink-0">
      {link.status === 'loading' && <p className="text-soma-muted">Loading your check-in link…</p>}
      {link.status === 'failed' && (
        <>
          <p role="alert">
            Your clinic’s check-in link could not be loaded, so printing is off. Try again. If it
            keeps failing, contact support.
          </p>
          <WordAction onClick={onRetry}>Try again</WordAction>
        </>
      )}
      {link.status === 'ready' && (
        <>
          <p className="text-soma-muted">{link.clinicName}</p>
          <h2 className="text-soma-h2">Scan to check in</h2>
          <QrCode value={link.url} className="h-56 w-56 bg-white p-2" />
          <p className="break-all text-soma-sm text-soma-muted">{link.url}</p>
          <p>Reasons offered: {link.symptomChips.join(', ')}</p>
          <a
            href={link.url}
            target="_blank"
            rel="noreferrer"
            className="font-semibold text-soma-pen underline-offset-4 hover:underline print:hidden"
          >
            Open the phone form
          </a>
        </>
      )}
    </article>
  );
}
