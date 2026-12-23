import type { RxDraft } from '@clinic-os/schemas';
import { AlertCircle, Check, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { createEmptyRxDraft } from '../api/merge';
import { confirmRepeatedDose, type RepeatLastRxResult } from '../api/repeat';
import { manifest } from '../manifest';
import { QuickDictateButton, type QuickDictateMergedEvent } from './QuickDictateButton';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Stand-alone host page for `/quick-dictate` (for dock-matrix verification and E2E).
 * Uses `?encounter=<uuid>` when opened directly.
 */
export default function QuickDictatePage() {
  const fromUrl =
    typeof window === 'undefined'
      ? null
      : new URLSearchParams(window.location.search).get('encounter');
  const [encounterId] = useState<string | null>(fromUrl && UUID_RE.test(fromUrl) ? fromUrl : null);
  const [draft, setDraft] = useState<RxDraft>(() => createEmptyRxDraft());
  const [needsConfirm, setNeedsConfirm] = useState<number[]>([]);
  const [repeatLoading, setRepeatLoading] = useState(false);
  const [repeatError, setRepeatError] = useState<string | null>(null);
  const [lastClipWipedAt, setLastClipWipedAt] = useState<string | null>(null);

  const handleMerged = (ev: QuickDictateMergedEvent) => {
    setDraft(ev.mergedRx);
    setLastClipWipedAt(ev.wipedAt);
  };

  const handleRepeatLast = async () => {
    if (!encounterId || repeatLoading) return;
    setRepeatLoading(true);
    setRepeatError(null);
    try {
      const res = await globalThis.fetch(
        `/api/d/quick-dictate/encounters/${encodeURIComponent(encounterId)}/repeat-last`,
        { method: 'POST', credentials: 'same-origin' },
      );
      const body = (await res.json().catch(() => null)) as
        ({ ok?: boolean; error?: string } & Partial<RepeatLastRxResult>) | null;
      if (!res.ok || !body?.ok || !body.draft) {
        setRepeatError(
          body?.error === 'no_prior_approved_rx'
            ? 'No previous approved prescription found for this patient.'
            : 'Could not load last approved prescription.',
        );
        return;
      }
      setDraft(body.draft);
      setNeedsConfirm(Array.isArray(body.needs_confirm) ? body.needs_confirm : []);
    } catch {
      setRepeatError('Network error while loading last prescription.');
    } finally {
      setRepeatLoading(false);
    }
  };

  return (
    <section
      data-dock-page="quick-dictate"
      className="max-w-3xl p-gutter-xl flex flex-col gap-gutter-md bg-light-surface border border-light-outline-variant rounded-xl"
    >
      <header className="flex flex-col gap-1">
        <h1 className="font-headline text-headline-lg text-light-on-surface">{manifest.name}</h1>
        <p className="font-body text-body-md text-light-on-surface-variant">
          Push-to-talk short dictation (up to 60 s) and Repeat Last Rx fallback — works even when
          ambient scribe is off.
        </p>
      </header>

      {encounterId ? (
        <div className="flex flex-col gap-gutter-md">
          <div className="flex flex-wrap items-center gap-3">
            <QuickDictateButton
              encounterId={encounterId}
              currentDraft={draft}
              onMergedDraft={handleMerged}
            />
            <button
              type="button"
              onClick={() => void handleRepeatLast()}
              disabled={repeatLoading}
              className="inline-flex items-center gap-2 min-h-[40px] px-4 rounded-full border border-light-outline-variant bg-light-surface text-light-on-surface hover:bg-light-surface-container font-label text-label-sm transition-colors duration-state-change disabled:opacity-50"
            >
              <RotateCcw className="w-4 h-4" aria-hidden="true" />
              <span>{repeatLoading ? 'Loading…' : 'Repeat Last Rx'}</span>
            </button>
          </div>

          {lastClipWipedAt && (
            <p className="text-xs text-light-on-surface-variant font-mono tabular-nums">
              Audio processed and wiped.
            </p>
          )}

          {repeatError && (
            <p
              role="alert"
              className="inline-flex items-center gap-1.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md px-2.5 py-1.5"
            >
              <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{repeatError}</span>
            </p>
          )}

          {draft.medications.length > 0 && (
            <div className="flex flex-col gap-2 border-t border-light-outline-variant pt-4">
              <h2 className="font-label text-label-sm text-light-on-surface">Working draft</h2>
              <ul className="flex flex-col gap-2">
                {draft.medications.map((med, idx) => {
                  const unconfirmed = needsConfirm.includes(idx);
                  return (
                    <li
                      key={`${med.brand ?? med.generic_salt ?? 'med'}-${idx}`}
                      className="flex items-center justify-between gap-3 rounded-lg border border-light-outline-variant px-3 py-2 bg-light-background"
                    >
                      <div className="flex flex-col">
                        <span className="font-body text-body-md text-light-on-surface">
                          {med.brand ?? med.generic_salt}
                        </span>
                        <span className="text-xs text-light-on-surface-variant font-mono tabular-nums">
                          {[med.dose ?? 'Select dose', med.frequency ?? 'Select frequency'].join(
                            ' · ',
                          )}
                        </span>
                      </div>
                      {unconfirmed && (
                        <button
                          type="button"
                          onClick={() => setNeedsConfirm((prev) => confirmRepeatedDose(prev, idx))}
                          className="inline-flex items-center gap-1.5 min-h-[32px] px-3 rounded-md bg-amber-50 border border-amber-300 text-amber-900 hover:bg-amber-100 text-xs font-label transition-colors duration-state-change"
                        >
                          <Check className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Tap to confirm dose</span>
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      ) : (
        <p className="font-body text-body-md text-light-on-surface-variant">
          Open an active consultation to dictate a short clip or repeat the patient&apos;s last
          approved prescription.
        </p>
      )}
    </section>
  );
}
