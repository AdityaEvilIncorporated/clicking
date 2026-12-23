import { DockSlot } from '@clinic-os/dock-sdk/react';
import { ClipboardList, Receipt, Search, Settings, Users } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ClinicalToast, OfflineHairlineBar, QueueSkeleton } from '@clinic-os/ui';
import {
  callNextEncounter,
  cancelEncounter,
  checkInPatient,
  fetchReceptionState,
  markPrescriptionPrinted,
  reorderQueue,
  searchPatients,
  sendPrescriptionWhatsApp,
  skipEncounter,
  subscribeQueueStream,
  type CheckInRequest,
} from './api-client';
import { LiveQueueColumn } from './LiveQueueColumn';
import { PrintTrayColumn } from './PrintTrayColumn';
import { QuickCheckInCard } from './QuickCheckInCard';
import type { PatientMatchDto, ReceptionStateDto } from './types';

export interface ReceptionQueuePageProps {
  clinicName?: string;
  userInitials?: string;
  initialState?: ReceptionStateDto;
  skipInitialFetch?: boolean;
}

const EMPTY_STATE: ReceptionStateDto = {
  settings: {
    default_fee_inr: 500,
    token_prefix: 'A',
    consent_notice_version: '2026-12-v1',
    require_ambient_consent: true,
  },
  doctors: [],
  in_cabin: [],
  waiting: [],
  print_tray: [],
  stats: {
    total_waiting: 0,
    in_cabin_count: 0,
    avg_wait_minutes: 0,
  },
};

export function ReceptionQueueDesk({
  clinicName = 'Clinic OS',
  userInitials = 'RX',
  initialState,
  skipInitialFetch = false,
}: ReceptionQueuePageProps) {
  const [state, setState] = useState<ReceptionStateDto>(initialState ?? EMPTY_STATE);
  const [loading, setLoading] = useState<boolean>(!initialState && !skipInitialFetch);
  const [busy, setBusy] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [familyMatches, setFamilyMatches] = useState<PatientMatchDto[]>([]);
  const [selectedPatient, setSelectedPatient] = useState<PatientMatchDto | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? !navigator.onLine
      : false,
  );
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3200);
  }, []);

  const refreshState = useCallback(async () => {
    try {
      const next = await fetchReceptionState();
      setState(next);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not load front desk queue');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (skipInitialFetch) return;
    void refreshState();
    return subscribeQueueStream(() => {
      void refreshState();
    });
  }, [refreshState, skipInitialFetch]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (!inField && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleSearchChange = (q: string) => {
    setSearchQuery(q);
    if (selectedPatient && q !== selectedPatient.phone) {
      setSelectedPatient(null);
    }
    const trimmed = q.trim();
    if (trimmed.length < 2) {
      setFamilyMatches([]);
      return;
    }
    void searchPatients(trimmed)
      .then((matches) => setFamilyMatches(matches))
      .catch(() => undefined);
  };

  const handleCheckIn = async (payload: CheckInRequest) => {
    setBusy(true);
    try {
      const res = await checkInPatient(payload);
      setSearchQuery('');
      setFamilyMatches([]);
      setSelectedPatient(null);
      await refreshState();
      showToast(
        `Token ${state.settings.token_prefix}-${String(res.token_number).padStart(2, '0')} issued`,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCallNext = async (encounterId: string) => {
    await callNextEncounter(encounterId);
    await refreshState();
    showToast('Patient called to cabin');
  };

  const handleSkip = async (encounterId: string) => {
    await skipEncounter(encounterId);
    await refreshState();
    showToast('Token skipped');
  };

  const handleCancel = async (encounterId: string) => {
    await cancelEncounter(encounterId);
    await refreshState();
    showToast('Token cancelled');
  };

  const handleReorder = async (orderedIds: string[]) => {
    await reorderQueue(orderedIds);
    await refreshState();
  };

  const printBlobViaIframe = (blob: Blob): void => {
    const url = URL.createObjectURL(blob);
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.style.visibility = 'hidden';
    iframe.src = url;
    iframe.addEventListener('load', () => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } finally {
        window.setTimeout(() => {
          iframe.remove();
          URL.revokeObjectURL(url);
        }, 60_000);
      }
    });
    document.body.appendChild(iframe);
  };

  const blobToBase64 = async (blob: Blob): Promise<string> => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.byteLength; i += chunkSize) {
      const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
      binary += String.fromCharCode(...slice);
    }
    return btoa(binary);
  };

  const handlePrint = async (prescriptionId: string) => {
    let printedStoredPdf = false;
    if (typeof window !== 'undefined' && typeof fetch === 'function') {
      try {
        const pdfRes = await fetch(`/api/rx/${encodeURIComponent(prescriptionId)}/pdf`, {
          credentials: 'include',
        });
        if (pdfRes.ok && (pdfRes.headers.get('content-type') ?? '').includes('application/pdf')) {
          const blob = await pdfRes.blob();
          printBlobViaIframe(blob);
          printedStoredPdf = true;
        }
      } catch {
        // Fall back to browser print when no stored PDF exists yet.
      }
    }
    await markPrescriptionPrinted(prescriptionId);
    if (!printedStoredPdf && typeof window !== 'undefined' && typeof window.print === 'function') {
      try {
        window.print();
      } catch {
        // Headless test environments may stub or omit print.
      }
    }
    await refreshState();
    showToast(printedStoredPdf ? 'Official PDF sent to printer' : 'Prescription sent to printer');
  };

  const handleWhatsApp = async (prescriptionId: string) => {
    let targetUrl: string | null = null;
    if (typeof fetch === 'function') {
      try {
        const pdfRes = await fetch(`/api/rx/${encodeURIComponent(prescriptionId)}/pdf`, {
          credentials: 'include',
        });
        if (pdfRes.ok && (pdfRes.headers.get('content-type') ?? '').includes('application/pdf')) {
          const pdfBase64 = await blobToBase64(await pdfRes.blob());
          const shareRes = await fetch(`/api/rx/${encodeURIComponent(prescriptionId)}/share`, {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ pdfBase64, language: 'en' }),
          });
          if (shareRes.ok) {
            const shareJson = (await shareRes.json().catch(() => null)) as {
              ok?: boolean;
              whatsappUrl?: string;
            } | null;
            if (shareJson?.ok && shareJson.whatsappUrl) {
              targetUrl = shareJson.whatsappUrl;
            }
          }
        }
      } catch {
        // Fall back to reception-queue wa.me link when no PDF was uploaded yet.
      }
    }

    const res = await sendPrescriptionWhatsApp(prescriptionId);
    const finalUrl = targetUrl ?? res.wa_me_url;
    if (typeof window !== 'undefined') {
      window.open(finalUrl, '_blank', 'noopener,noreferrer');
    }
    await refreshState();
    showToast('WhatsApp link opened');
  };

  return (
    <div
      data-dock-page="reception-queue"
      className="min-h-screen bg-light-background text-light-on-background font-body flex flex-col -m-gutter-xl"
    >
      <OfflineHairlineBar offline={isOffline} />

      {/* Whisper-quiet 52px Top Bar */}
      <header className="h-[52px] bg-light-surface border-b border-light-outline-variant px-gutter-xl flex items-center justify-between gap-gutter-lg sticky top-0 z-30">
        <div className="flex items-center gap-gutter-sm">
          <div className="w-7 h-7 rounded bg-light-primary text-light-on-primary flex items-center justify-center font-headline text-label-lg">
            C
          </div>
          <span className="font-title text-title-md text-light-on-surface">{clinicName}</span>
        </div>

        <div className="flex items-center gap-gutter-md">
          <DockSlot name="reception.toolbar" />
          <button
            type="button"
            onClick={() => searchInputRef.current?.focus()}
            className="inline-flex items-center gap-gutter-sm h-9 px-gutter-md rounded bg-light-surface-container-low border border-light-outline-variant text-light-on-surface-variant hover:border-light-primary font-body text-body-sm"
          >
            <Search className="w-4 h-4" aria-hidden="true" />
            <span>Search patient...</span>
            <span className="font-mono text-mono-sm ml-gutter-sm">⌘K</span>
          </button>
          <div
            className="w-8 h-8 rounded-full bg-light-primary-container text-light-on-primary-container flex items-center justify-center font-label text-label-sm"
            title="Reception Desk"
          >
            {userInitials}
          </div>
        </div>
      </header>

      <div className="flex-1 flex min-h-0">
        {/* Ultra-Quiet 56px Left Icon Rail */}
        <nav
          aria-label="Reception navigation"
          className="w-14 bg-light-surface border-r border-light-outline-variant flex flex-col items-center py-gutter-lg gap-gutter-md shrink-0"
        >
          <a
            href="/reception-queue"
            title="Front Desk"
            aria-current="page"
            className="w-10 h-10 rounded-lg flex items-center justify-center bg-light-primary-container text-light-on-primary-container"
          >
            <ClipboardList className="w-5 h-5" aria-hidden="true" />
          </a>
          <a
            href="/patients"
            title="Patients"
            className="w-10 h-10 rounded-lg flex items-center justify-center text-light-on-surface-variant hover:bg-light-surface-container"
          >
            <Users className="w-5 h-5" aria-hidden="true" />
          </a>
          <a
            href="/billing"
            title="Billing"
            className="w-10 h-10 rounded-lg flex items-center justify-center text-light-on-surface-variant hover:bg-light-surface-container"
          >
            <Receipt className="w-5 h-5" aria-hidden="true" />
          </a>
          <a
            href="/settings"
            title="Settings"
            className="mt-auto w-10 h-10 rounded-lg flex items-center justify-center text-light-on-surface-variant hover:bg-light-surface-container"
          >
            <Settings className="w-5 h-5" aria-hidden="true" />
          </a>
        </nav>

        {loading ? (
          <main className="flex-1 p-gutter-xl">
            <QueueSkeleton rows={4} />
          </main>
        ) : (
          <div className="flex-1 flex flex-col min-h-0">
            {errorMsg && (
              <div
                role="alert"
                className="mx-gutter-lg mt-gutter-md rounded-lg bg-safety-red-bg text-on-safety-red-bg border border-safety-red/20 px-gutter-md py-gutter-sm text-body-sm"
              >
                {errorMsg}
              </div>
            )}
            <main className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0">
              <QuickCheckInCard
                searchInputRef={searchInputRef}
                doctors={state.doctors}
                defaultFeeInr={state.settings.default_fee_inr}
                noticeVersion={state.settings.consent_notice_version}
                searchQuery={searchQuery}
                familyMatches={familyMatches}
                selectedPatient={selectedPatient}
                busy={busy}
                onSearchChange={handleSearchChange}
                onSelectFamilyMember={(p) => {
                  setSelectedPatient(p);
                  setSearchQuery(p.phone);
                }}
                onAddNewMember={() => setSelectedPatient(null)}
                onSubmitCheckIn={handleCheckIn}
              />

              <LiveQueueColumn
                doctors={state.doctors}
                inCabin={state.in_cabin}
                waiting={state.waiting}
                avgWaitMinutes={state.stats.avg_wait_minutes}
                tokenPrefix={state.settings.token_prefix}
                onFocusCheckIn={() => searchInputRef.current?.focus()}
                onCallNext={handleCallNext}
                onSkip={handleSkip}
                onCancel={handleCancel}
                onReorder={handleReorder}
              />

              <PrintTrayColumn
                items={state.print_tray}
                onPrint={handlePrint}
                onWhatsApp={handleWhatsApp}
              />
            </main>
          </div>
        )}
      </div>

      <ClinicalToast
        visible={Boolean(toastMsg)}
        message={toastMsg ?? ''}
        onDismiss={() => setToastMsg(null)}
      />
    </div>
  );
}

export default function ReceptionQueuePage() {
  return <ReceptionQueueDesk />;
}
