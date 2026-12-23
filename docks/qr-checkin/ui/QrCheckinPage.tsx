import { Check, Copy, ExternalLink, Printer, QrCode, Smartphone } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  fetchClinicSlugSummary,
  fetchQrInfo,
  fetchQrSubmissions,
  type ClinicSlugSummary,
  type QrInfoResponse,
  type QrSubmissionItem,
} from './api-client';
import { SubmissionList } from './SubmissionList';

const REFRESH_MS = 15_000;

function buildDeterministicMatrix(seed: string): boolean[] {
  const cells = 49; // 7x7 crisp preview grid
  const out: boolean[] = [];
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  for (let i = 0; i < cells; i++) {
    const r = Math.floor(i / 7);
    const c = i % 7;
    const isCorner = (r < 2 && c < 2) || (r < 2 && c > 4) || (r > 4 && c < 2);
    if (isCorner) {
      out.push(true);
    } else {
      hash ^= i * 31 + 17;
      hash = Math.imul(hash, 16777619);
      out.push((hash & 1) === 1);
    }
  }
  return out;
}

export default function QrCheckinPage() {
  const [info, setInfo] = useState<QrInfoResponse | null>(null);
  const [clinic, setClinic] = useState<ClinicSlugSummary | null>(null);
  const [submissions, setSubmissions] = useState<QrSubmissionItem[]>([]);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setSubmissions(await fetchQrSubmissions());
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [qrInfo, slugSummary] = await Promise.all([fetchQrInfo(), fetchClinicSlugSummary()]);
        if (!active) return;
        setInfo(qrInfo);
        setClinic(slugSummary);
      } catch {
        // Keep calm empty state when API is mocked/SSR
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const slug = clinic?.slug ?? 'arogya-care-clinic';
  const clinicName = clinic?.name ?? 'Clinic Reception';
  const checkinPath = `/p/checkin/${slug}`;
  const matrix = buildDeterministicMatrix(checkinPath);

  async function copyPath() {
    const target =
      typeof window !== 'undefined' ? `${window.location.origin}${checkinPath}` : checkinPath;
    try {
      await navigator.clipboard.writeText(target);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section
      data-dock-page="qr-checkin"
      className="min-h-full bg-light-background text-light-on-background p-gutter-xl flex flex-col gap-gutter-xl"
    >
      <header className="flex flex-wrap items-center justify-between gap-gutter-md border-b border-light-outline-variant pb-gutter-lg">
        <div className="flex items-center gap-gutter-md">
          <div className="w-10 h-10 rounded-lg bg-light-primary-container text-light-on-primary-container flex items-center justify-center">
            <QrCode className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="font-headline text-headline-md text-light-on-surface">
              QR Self Check-In
            </h1>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Walk-in patients scan the desk QR and type their details. Confirm who they are here to
              add them to the queue.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-gutter-sm print:hidden">
          <button
            type="button"
            onClick={() => void copyPath()}
            className="min-h-[40px] px-gutter-md rounded border border-light-outline-variant bg-light-surface text-light-on-surface hover:bg-light-surface-container font-label text-label-sm inline-flex items-center gap-gutter-xs"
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
            onClick={() => window.print()}
            className="min-h-[40px] px-gutter-md rounded bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm inline-flex items-center gap-gutter-xs"
          >
            <Printer className="w-4 h-4" aria-hidden="true" />
            Print Desk QR
          </button>
        </div>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl items-start">
        <article className="lg:col-span-5 bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col items-center text-center gap-gutter-md">
          <span className="font-label text-label-sm text-light-primary uppercase tracking-wider">
            {clinicName}
          </span>
          <h2 className="font-headline text-headline-md text-light-on-surface">Scan to Check In</h2>
          <div
            aria-label={`QR preview for ${checkinPath}`}
            className="w-44 h-44 rounded-xl border-2 border-light-primary p-3 bg-light-surface grid grid-cols-7 gap-1"
          >
            {matrix.map((on, idx) => (
              <span
                key={idx}
                className={on ? 'rounded-[2px] bg-light-on-surface' : 'bg-transparent'}
              />
            ))}
          </div>
          <p className="font-mono text-mono-sm text-light-on-surface-variant break-all">
            {checkinPath}
          </p>
          <div className="flex flex-wrap justify-center gap-gutter-xs">
            {(info?.settings.symptom_chips ?? ['Fever', 'Cough / Cold', 'Follow-up']).map(
              (chip) => (
                <span
                  key={chip}
                  className="px-gutter-sm py-1 rounded bg-light-surface-container text-light-on-surface-variant font-label text-label-sm"
                >
                  {chip}
                </span>
              ),
            )}
          </div>
          <a
            href={checkinPath}
            target="_blank"
            rel="noreferrer"
            className="mt-gutter-xs font-label text-label-sm text-light-primary hover:underline inline-flex items-center gap-1 print:hidden"
          >
            <Smartphone className="w-4 h-4" aria-hidden="true" />
            Open Mobile Form
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
          </a>
        </article>

        <SubmissionList
          submissions={submissions}
          loading={loading}
          loadFailed={loadFailed}
          onChanged={refresh}
        />
      </div>
    </section>
  );
}
