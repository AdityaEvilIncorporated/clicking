import type { Language } from '@clinic-os/schemas';
import { Check, Copy, ExternalLink, MessageCircle, Printer } from 'lucide-react';
import { useState } from 'react';
import { resolveSignatureImgSrc } from '../../lib/clinic-api';
import type { ConsultApproveResponseDto, ConsultWorkspaceDto } from '../../lib/consult-api';
import { blobToBase64, generateRxPdfBlob, printRxPdf } from '../../lib/rx-pdf/browser';
import type { RxPdfInput } from '../../lib/rx-pdf/types';

export interface ConsultPrintShareBarProps {
  prescription: ConsultApproveResponseDto['prescription'];
  patient: ConsultWorkspaceDto['patient'];
  clinic: ConsultWorkspaceDto['clinic'];
  language: Language;
  /** Optional public origin override for C2 share links (defaults to server/request origin). */
  publicOrigin?: string;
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

async function fetchSignatureDataUrl(rawUrl: string | null | undefined): Promise<string | null> {
  const resolved = resolveSignatureImgSrc(rawUrl);
  if (!resolved || typeof fetch !== 'function') return null;
  if (resolved.startsWith('data:image/')) return resolved;
  try {
    const res = await fetch(resolved, { credentials: 'include' });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') ?? 'image/png';
    if (!contentType.startsWith('image/')) return null;
    const blob = await res.blob();
    const base64 = await blobToBase64(blob);
    return `data:${contentType.split(';')[0]};base64,${base64}`;
  } catch {
    return null;
  }
}

export function ConsultPrintShareBar({
  prescription,
  patient,
  clinic,
  language,
  publicOrigin,
  onNotify,
}: ConsultPrintShareBarProps) {
  const [printing, setPrinting] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [shareResult, setShareResult] = useState<ShareResultState | null>(null);
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function buildPdfInput(calibrationTest = false): Promise<RxPdfInput> {
    // Printed details come from the prescription itself, never from whoever is signed in. The
    // signature and specialty are added only when the signed-in doctor is the approver.
    const approver = prescription.approver;
    const ownProfile =
      clinic.doctor_profile?.registration_number === approver.registration_number &&
      clinic.doctor_profile.council === approver.council
        ? clinic.doctor_profile
        : null;
    const signatureDataUrl = await fetchSignatureDataUrl(ownProfile?.signature_url);
    return {
      clinic: {
        name: clinic.name,
        city: clinic.city,
        state: clinic.state,
      },
      doctor: {
        name: approver.name,
        qualifications: approver.qualifications,
        registrationNumber: approver.registration_number,
        council: approver.council,
        specialty: ownProfile?.specialty ?? null,
        signatureDataUrl,
      },
      patient: {
        fullName: patient.full_name,
        ageYears: patient.age_years,
        sex: patient.sex,
        weightKg: patient.weight_kg,
      },
      rx: prescription.structured_rx,
      language,
      letterhead: clinic.letterhead,
      ...(prescription.approved_at ? { issuedAt: prescription.approved_at } : {}),
      rxVersion: prescription.version,
      calibrationTest,
    };
  }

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

  async function handleWhatsAppShare() {
    if (sharing) return;
    setSharing(true);
    setErrorMsg(null);
    try {
      const input = await buildPdfInput(false);
      const blob = await generateRxPdfBlob(input);
      const pdfBase64 = await blobToBase64(blob);

      const res = await fetch(`/api/rx/${encodeURIComponent(prescription.id)}/share`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          pdfBase64,
          language,
          ...(publicOrigin ? { publicOrigin } : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as
        ({ ok: true } & ShareResultState) | { ok: false; error?: string } | null;

      if (!res.ok || !data || !data.ok) {
        throw new Error(
          data && !data.ok && data.error ? data.error : `Share failed (${res.status})`,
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
      if (typeof window !== 'undefined') {
        try {
          window.open(next.whatsappUrl, '_blank', 'noopener,noreferrer');
        } catch {
          // Popup blockers or headless environments can still use the rendered link.
        }
      }
      onNotify?.('WhatsApp share link ready');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not create WhatsApp share link');
    } finally {
      setSharing(false);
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
      onNotify?.('Copy unavailable — select link manually');
    }
  }

  return (
    <div className="flex flex-col items-end gap-gutter-xs" data-testid="consult-print-share-bar">
      <div className="flex flex-wrap items-center gap-gutter-xs">
        <button
          type="button"
          disabled={printing}
          onClick={() => void handlePrintPdf(false)}
          className="min-h-[34px] px-gutter-md rounded border border-light-outline-variant bg-light-surface hover:bg-light-surface-container font-label text-label-sm text-light-on-surface inline-flex items-center gap-1.5 disabled:opacity-50"
        >
          <Printer className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{printing ? 'Preparing PDF…' : 'Print PDF'}</span>
        </button>

        {clinic.letterhead.mode === 'preprinted' && (
          <button
            type="button"
            disabled={printing}
            onClick={() => void handlePrintPdf(true)}
            className="min-h-[34px] px-gutter-sm rounded border border-light-outline-variant bg-light-surface hover:bg-light-surface-container font-label text-label-sm text-light-on-surface-variant disabled:opacity-50"
          >
            Test margin
          </button>
        )}

        <button
          type="button"
          disabled={sharing}
          onClick={() => void handleWhatsAppShare()}
          className="min-h-[34px] px-gutter-md rounded border border-clinical-teal/30 bg-light-surface hover:bg-light-primary-container font-label text-label-sm text-clinical-teal inline-flex items-center gap-1.5 disabled:opacity-50"
        >
          <MessageCircle className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{sharing ? 'Creating link…' : 'Send via WhatsApp'}</span>
        </button>
      </div>

      {shareResult && (
        <div
          data-testid="rx-share-ready"
          className="flex flex-wrap items-center justify-end gap-gutter-xs text-label-sm text-light-on-surface-variant"
        >
          <a
            href={shareResult.whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="rx-whatsapp-link"
            className="inline-flex items-center gap-1 font-label text-clinical-teal hover:underline"
          >
            <span>Open WhatsApp</span>
            <ExternalLink className="w-3 h-3" aria-hidden="true" />
          </a>
          <span aria-hidden="true">·</span>
          <a
            href={shareResult.sharePath}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="rx-share-link"
            className="font-mono text-mono-sm text-light-on-surface hover:underline"
          >
            {shareResult.sharePath}
          </a>
          <button
            type="button"
            onClick={() => void handleCopyShareLink()}
            aria-label="Copy patient prescription link"
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-light-outline-variant bg-light-surface hover:bg-light-surface-container text-light-on-surface"
          >
            {copied ? (
              <Check className="w-3 h-3 text-safety-green" aria-hidden="true" />
            ) : (
              <Copy className="w-3 h-3" aria-hidden="true" />
            )}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
          <span className="text-body-sm text-light-outline">{`(${shareResult.pinHint})`}</span>
        </div>
      )}

      {errorMsg && (
        <p role="alert" className="font-body text-body-sm text-safety-red">
          {errorMsg}
        </p>
      )}
    </div>
  );
}
