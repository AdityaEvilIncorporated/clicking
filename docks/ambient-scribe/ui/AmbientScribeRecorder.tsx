import {
  ConsultExtractingSkeleton,
  MicBlockedRecovery,
  OfflineHairlineBar,
  ScribeRecordingBar,
} from '@clinic-os/ui';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { openChunkBuffer, type ChunkBuffer } from './capture/buffer';
import {
  createCaptureController,
  type CaptureController,
  type CaptureState,
  type FallbackReason,
} from './capture/controller';
import { createFetchTransport, type ScribeTransport } from './capture/transport';
import { loadBrowserDetector, startSpeechMonitor } from './capture/vad';

/*
 * The ambient-scribe recorder (s1 motion components from packages/ui). The consult workspace
 * (T-022) mounts it in the `consult.capture` slot; until then the dock page hosts it.
 */

export interface AmbientScribeRecorderProps {
  encounterId: string;
  /** Trim silent chunks with Silero VAD before upload (default true). */
  trimSilence?: boolean;
  onDraft?: (draft: unknown) => void;
  /** Quick Dictation / manual entry (T-023). */
  onFallback?: (reason: FallbackReason) => void;
  /** Tests and the e2e harness only. */
  transport?: ScribeTransport;
}

export const FALLBACK_TEXT: Record<FallbackReason, string> = {
  mic_denied: 'Microphone access is blocked.',
  no_mic: 'No microphone was found. Connect one, or type the prescription.',
  unsupported: 'This browser cannot record audio. Type the prescription instead.',
  upload_timeout:
    'The recording could not be uploaded within 5 minutes and was deleted. Use Quick Dictation or type the prescription.',
  session_closed:
    'This recording is no longer available. Use Quick Dictation or type the prescription.',
  no_speech: 'No speech was picked up. Use Quick Dictation or type the prescription.',
  extraction_unavailable:
    'The scribe is not available right now. The audio was deleted. Use Quick Dictation or type the prescription.',
  consent_required:
    'The patient has not agreed to voice recording, or has withdrawn. Nothing was kept. Type the prescription instead.',
  scribe_not_live:
    'The scribe is not turned on for this clinic. Nothing was kept. Use Quick Dictation or type the prescription.',
  role_not_allowed: 'Only a doctor or the clinic owner can record. Nothing was kept.',
  extraction_failed:
    'The scribe could not read this recording. The audio was deleted. Use Quick Dictation or type the prescription.',
};

function useController(props: AmbientScribeRecorderProps): CaptureController | null {
  const [controller, setController] = useState<CaptureController | null>(null);
  useEffect(() => {
    let cancelled = false;
    let made: CaptureController | null = null;
    let buffer: ChunkBuffer | null = null;
    void (async () => {
      buffer = await openChunkBuffer();
      if (cancelled) {
        buffer.close();
        return;
      }
      made = createCaptureController({
        encounterId: props.encounterId,
        buffer,
        transport: props.transport ?? createFetchTransport(),
        trimSilence: props.trimSilence ?? true,
        loadDetector: loadBrowserDetector,
        startMonitor: (stream, d) => startSpeechMonitor(stream, d),
      });
      setController(made);
      await made.restore();
    })();
    return () => {
      cancelled = true;
      void made?.dispose().finally(() => buffer?.close());
    };
  }, [props.encounterId, props.trimSilence, props.transport]);
  return controller;
}

const IDLE: CaptureState = {
  phase: 'idle',
  sessionId: null,
  elapsedMs: 0,
  pending: 0,
  online: true,
  hidden: false,
  wasHidden: false,
  vad: 'off',
  trimmed: 0,
  fallback: null,
  draft: null,
};

export function AmbientScribeRecorder(props: AmbientScribeRecorderProps) {
  const controller = useController(props);
  const state = useSyncExternalStore(
    (fn) => controller?.subscribe(fn) ?? (() => undefined),
    () => controller?.getState() ?? IDLE,
    () => IDLE,
  );

  useEffect(() => {
    if (!controller) return;
    const onVis = () => void controller.setHidden(document.visibilityState === 'hidden');
    const onOnline = () => controller.setOnline(true);
    const onOffline = () => controller.setOnline(false);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [controller]);

  const { onDraft, onFallback } = props;
  useEffect(() => {
    if (state.phase === 'done') onDraft?.(state.draft);
    if (state.phase === 'fallback' && state.fallback) onFallback?.(state.fallback);
  }, [state.phase, state.draft, state.fallback, onDraft, onFallback]);

  const medicines = useMemo(() => draftMedicineCount(state.draft), [state.draft]);
  const barState =
    state.phase === 'recording' ? 'recording' : state.phase === 'paused' ? 'paused' : 'idle';

  return (
    <div
      className="flex flex-col gap-gutter-md"
      data-scribe-phase={state.phase}
      data-scribe-vad={state.vad}
      data-scribe-pending={state.pending}
      data-scribe-trimmed={state.trimmed}
    >
      <OfflineHairlineBar offline={!state.online} pendingCount={state.pending} />

      {(state.phase === 'idle' ||
        state.phase === 'requesting' ||
        state.phase === 'recording' ||
        state.phase === 'paused') && (
        <div className="flex items-center gap-gutter-md">
          <ScribeRecordingBar
            state={barState}
            elapsedSeconds={Math.floor(state.elapsedMs / 1000)}
            onStart={() => void controller?.start()}
            onPause={() => void controller?.pause()}
            onResume={() => void controller?.resume()}
            onFinish={() => void controller?.finish()}
          />
          {(state.phase === 'recording' || state.phase === 'paused') && (
            <button
              type="button"
              onClick={() => void controller?.discard()}
              className="min-h-[32px] px-gutter-md rounded-full text-light-on-surface-variant hover:bg-light-surface-container font-label text-label-sm transition-colors duration-state-change"
            >
              Discard
            </button>
          )}
        </div>
      )}

      {state.wasHidden && !state.hidden && state.phase === 'recording' && (
        <p role="status" className="font-body text-body-sm text-light-on-surface-variant">
          Recording continued while this tab was in the background.{' '}
          <button
            type="button"
            className="underline"
            onClick={() => controller?.dismissHiddenNotice()}
          >
            OK
          </button>
        </p>
      )}

      {state.phase === 'uploading' && (
        <p role="status" className="font-body text-body-sm text-light-on-surface-variant">
          Uploading the recording ({state.pending} left)…
        </p>
      )}

      {state.phase === 'extracting' && (
        <ConsultExtractingSkeleton state="extracting" caption="Drafting the prescription…" />
      )}

      {state.phase === 'done' && (
        <p role="status" className="font-body text-body-md text-light-on-surface">
          Draft ready: {medicines} {medicines === 1 ? 'medicine' : 'medicines'}. The audio has been
          deleted.
        </p>
      )}

      {state.phase === 'fallback' && state.fallback === 'mic_denied' && (
        <MicBlockedRecovery
          onRetry={() => void controller?.start()}
          onFallback={() => onFallback?.('mic_denied')}
        />
      )}
      {state.phase === 'fallback' && state.fallback && state.fallback !== 'mic_denied' && (
        <p role="alert" className="font-body text-body-md text-light-on-surface">
          {FALLBACK_TEXT[state.fallback]}
        </p>
      )}
    </div>
  );
}

export function draftMedicineCount(draft: unknown): number {
  if (!draft || typeof draft !== 'object') return 0;
  if ('rx' in draft && draft.rx && typeof draft.rx === 'object' && 'medications' in draft.rx) {
    const m = (draft.rx as { medications: unknown }).medications;
    return Array.isArray(m) ? m.length : 0;
  }
  if ('medications' in draft) {
    const m = (draft as { medications: unknown }).medications;
    return Array.isArray(m) ? m.length : 0;
  }
  return 0;
}
