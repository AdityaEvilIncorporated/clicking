import type { RxDraft } from '@clinic-os/schemas';
import { WordAction } from '@clinic-os/ui';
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
      className="flex max-w-3xl flex-col gap-4 bg-white p-6 font-soma text-soma-md text-soma-ink"
    >
      <h1 className="font-soma-head text-soma-title">{manifest.name}</h1>
      {encounterId ? (
        <>
          <p>Speak for up to 60 seconds, or copy the last prescription of this patient.</p>
          <div className="flex flex-wrap items-start gap-x-6">
            <QuickDictateButton
              encounterId={encounterId}
              currentDraft={draft}
              onMergedDraft={handleMerged}
            />
            <WordAction
              busy={repeatLoading}
              busyLabel="Loading"
              onClick={() => void handleRepeatLast()}
            >
              Repeat Last Rx
            </WordAction>
          </div>

          {lastClipWipedAt && <p role="status">Audio processed and wiped.</p>}

          {repeatError && (
            <p role="alert" className="font-semibold text-soma-red">
              {repeatError}
            </p>
          )}

          {draft.medications.length > 0 && (
            <div>
              <h2 className="font-soma-head text-soma-h2">Working draft</h2>
              <ul>
                {draft.medications.map((med, idx) => (
                  <li
                    key={`${med.brand ?? med.generic_salt ?? 'med'}-${idx}`}
                    className="flex min-h-[56px] flex-wrap items-center gap-x-6 border-b border-soma-row"
                  >
                    <span className="font-bold">{med.brand ?? med.generic_salt}</span>
                    <span className="tabular-nums">
                      {[med.dose ?? 'Select dose', med.frequency ?? 'Select frequency'].join(' · ')}
                    </span>
                    {needsConfirm.includes(idx) && (
                      <WordAction
                        className="ml-auto"
                        onClick={() => setNeedsConfirm((prev) => confirmRepeatedDose(prev, idx))}
                      >
                        Tap to confirm dose
                      </WordAction>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      ) : (
        <p>
          Open a consultation to dictate, or to repeat the patient’s last approved prescription.
        </p>
      )}
    </section>
  );
}
