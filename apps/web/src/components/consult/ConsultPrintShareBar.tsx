import type { Language, Vitals } from '@clinic-os/schemas';
import { deliveryWords, type Delivery } from '@clinic-os/station/messaging/delivery';
import { WordAction } from '@clinic-os/ui';
import { useEffect, useRef, useState } from 'react';
import { pdfSaveDone } from '../../consult/rx-pdf-saves';
import type { ConsultApproveResponseDto, ConsultWorkspaceDto } from '../../lib/consult-api';
import { blobToBase64, generateRxPdfBlob, printRxPdf } from '../../lib/rx-pdf/browser';
import { rxPdfInput } from '../../lib/rx-pdf/from-consult';

export interface ConsultPrintShareBarProps {
  prescription: ConsultApproveResponseDto['prescription'];
  patient: ConsultWorkspaceDto['patient'];
  clinic: ConsultWorkspaceDto['clinic'];
  /** The visit's vitals, printed as on the stored PDF. */
  vitals: Vitals;
  language: Language;
  onNotify?: (message: string) => void;
}

interface ShareResultState {
  token: string;
  sharePath: string;
  shareUrl: string;
  whatsappUrl: string;
  expiresAt: string;
  pinHint: string;
}

const link =
  'inline-flex min-h-[44px] items-center break-all font-semibold text-soma-pen underline-offset-4 hover:underline md:min-h-[40px]';

/** Null when nothing was ever queued, or the answer could not be had. */
async function fetchDelivery(prescriptionId: string): Promise<Delivery | null> {
  try {
    const res = await fetch(`/api/rx/${encodeURIComponent(prescriptionId)}/delivery`, {
      credentials: 'include',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { delivery?: Delivery | null };
    return data.delivery ?? null;
  } catch {
    return null;
  }
}

/** The server's answer when the clinic has automatic sending off: nothing was queued. */
const isOff = (delivery: Delivery) => delivery.state === 'failed' && delivery.reason === 'off';

export function ConsultPrintShareBar({
  prescription,
  patient,
  clinic,
  vitals,
  language,
  onNotify,
}: ConsultPrintShareBarProps) {
  const [printing, setPrinting] = useState(false);
  const [sharing, setSharing] = useState<'auto' | 'hand' | null>(null);
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const [checking, setChecking] = useState(false);
  // An older answer about the message never replaces a newer one.
  const latestDelivery = useRef(0);
  const [shareResult, setShareResult] = useState<ShareResultState | null>(null);
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function refreshDelivery() {
    const mine = ++latestDelivery.current;
    const found = await fetchDelivery(prescription.id);
    if (found && mine === latestDelivery.current) setDelivery(found);
  }

  async function checkAgain() {
    setChecking(true);
    await refreshDelivery();
    setChecking(false);
  }

  useEffect(() => {
    setShareResult(null);
    setDelivery(null);
    setErrorMsg(null);
    void refreshDelivery();
    return () => {
      latestDelivery.current += 1;
    };
  }, [prescription.id]);

  const buildPdfInput = (calibrationTest = false) =>
    rxPdfInput({ prescription, patient, clinic, vitals, language, calibrationTest });

  async function handlePrintPdf(calibrationTest = false) {
    if (printing) return;
    setPrinting(true);
    setErrorMsg(null);
    try {
      const input = await buildPdfInput(calibrationTest);
      const blob = await generateRxPdfBlob(input);
      printRxPdf(blob);
      onNotify?.(calibrationTest ? 'Calibration print opened' : 'Prescription PDF ready to print');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not generate prescription PDF');
    } finally {
      setPrinting(false);
    }
  }

  function openWhatsApp(url: string) {
    try {
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch {
      // Popup blockers or headless environments can still use the rendered link.
    }
  }

  /** `auto` asks Soma to send it; when the clinic has that off, the prepared chat opens. */
  async function handleShare(mode: 'auto' | 'hand') {
    if (sharing) return;
    setSharing(mode);
    setErrorMsg(null);
    try {
      const input = await buildPdfInput(false);
      const blob = await generateRxPdfBlob(input);
      const pdfBase64 = await blobToBase64(blob);
      await pdfSaveDone(prescription.id);

      const res = await fetch(`/api/rx/${encodeURIComponent(prescription.id)}/share`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          pdfBase64,
          language,
          send: mode === 'auto',
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | ({ ok: true; delivery?: Delivery | null } & ShareResultState)
        | { ok: false; error?: string }
        | null;

      if (!res.ok || !data || !data.ok) {
        throw new Error(
          data && !data.ok && data.error ? data.error : 'It was not shared. Try again in a minute.',
        );
      }

      const next: ShareResultState = {
        token: data.token,
        sharePath: data.sharePath,
        shareUrl: data.shareUrl,
        whatsappUrl: data.whatsappUrl,
        expiresAt: data.expiresAt,
        pinHint: data.pinHint,
      };
      setShareResult(next);
      const sent = mode === 'auto' ? data.delivery : null;
      if (sent && !isOff(sent)) {
        latestDelivery.current += 1;
        setDelivery(sent);
        await refreshDelivery();
      } else {
        openWhatsApp(next.whatsappUrl);
        onNotify?.('WhatsApp share link ready');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not create WhatsApp share link');
    } finally {
      setSharing(null);
    }
  }

  async function handleCopyShareLink() {
    if (!shareResult) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareResult.shareUrl);
      }
      setCopied(true);
      onNotify?.('Prescription link copied');
      if (typeof window !== 'undefined') {
        window.setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      onNotify?.('Copying did not work. Select the link and copy it.');
    }
  }

  return (
    <div data-testid="consult-print-share-bar">
      <div className="flex flex-wrap items-center gap-x-6">
        <WordAction
          busy={printing}
          busyLabel="Preparing"
          onClick={() => void handlePrintPdf(false)}
        >
          Print PDF
        </WordAction>
        {clinic.letterhead.mode === 'preprinted' && (
          <WordAction disabled={printing} onClick={() => void handlePrintPdf(true)}>
            Test margin
          </WordAction>
        )}
        <WordAction
          busy={sharing === 'auto'}
          busyLabel="Sending"
          disabled={sharing !== null}
          onClick={() => void handleShare('auto')}
        >
          Send on WhatsApp
        </WordAction>
        {shareResult ? (
          <a
            href={shareResult.whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="rx-whatsapp-link"
            className={link}
          >
            Send by hand
          </a>
        ) : (
          <WordAction
            busy={sharing === 'hand'}
            busyLabel="Creating link"
            disabled={sharing !== null}
            onClick={() => void handleShare('hand')}
          >
            Send by hand
          </WordAction>
        )}
      </div>

      {delivery && (
        <div className="flex flex-wrap items-center gap-x-6">
          <p
            role="status"
            data-testid="rx-delivery"
            className={delivery.state === 'failed' ? 'font-semibold text-soma-red' : undefined}
          >
            {`WhatsApp message: ${deliveryWords(delivery)}.`}
            {delivery.reason === 'unknown' && ' Ask the patient before you send it by hand.'}
          </p>
          {delivery.state !== 'read' && (
            <WordAction busy={checking} busyLabel="Checking" onClick={() => void checkAgain()}>
              Check again
            </WordAction>
          )}
        </div>
      )}

      {shareResult && (
        <div data-testid="rx-share-ready" className="flex flex-wrap items-center gap-x-6">
          <a
            href={shareResult.shareUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="rx-share-link"
            className={link}
          >
            {shareResult.sharePath}
          </a>
          <WordAction
            aria-label="Copy patient prescription link"
            onClick={() => void handleCopyShareLink()}
          >
            {copied ? 'Copied' : 'Copy'}
          </WordAction>
          <span className="text-soma-muted">{`(${shareResult.pinHint})`}</span>
        </div>
      )}

      {errorMsg && (
        <p role="alert" className="font-semibold text-soma-red">
          {errorMsg}
        </p>
      )}
    </div>
  );
}
