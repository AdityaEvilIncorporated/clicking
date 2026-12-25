import { GOOGLE_REFUSALS } from '@clinic-os/scribe/google';
import { FilledButton, MessageLine, Spinner, WordAction } from '@clinic-os/ui';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { openChunkBuffer, type ChunkBuffer } from './capture/buffer';
import {
  createCaptureController,
  type CaptureController,
  type CaptureState,
  type FallbackReason,
} from './capture/controller';
import { createLevelMeter, type LevelMeter } from './capture/level';
import { isRecordingSupported } from './capture/recorder';
import { createFetchTransport, type ScribeTransport } from './capture/transport';
import { loadBrowserDetector, startSpeechMonitor } from './capture/vad';
import { RecordingBand } from './RecordingBand';

/** Records the visit. The consultation screen mounts it in its `consult.capture` slot. */

/** What the screen around the recorder needs to know: Approve waits until it is idle again. */
export type RecorderPhase = 'idle' | 'recording' | 'writing';

export interface AmbientScribeRecorderProps {
  encounterId: string;
  /** Trim silent chunks with Silero VAD before upload (default true). */
  trimSilence?: boolean;
  onDraft?: (draft: unknown) => void;
  /** Quick Dictation / manual entry (T-023). */
  onFallback?: (reason: FallbackReason) => void;
  onPhase?: (phase: RecorderPhase) => void;
  /** Tests and the e2e harness only. */
  transport?: ScribeTransport;
}

export const FALLBACK_TEXT: Record<FallbackReason, string> = {
  ...GOOGLE_REFUSALS,
  mic_denied: 'Microphone access is blocked.',
  no_mic: 'No microphone was found. Connect one, or type the prescription.',
  unsupported: 'This browser cannot record audio. Type the prescription instead.',
  upload_timeout:
    'The recording could not be uploaded within 5 minutes and was deleted. Use Quick Dictation or type the prescription.',
  session_closed:
    'This recording is no longer available. Use Quick Dictation or type the prescription.',
  connection_lost:
    'This recording can’t be used. The internet was away too long, so the recording was deleted. Start a new recording or type the prescription.',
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

/** The doctor has just lost what was said, so this one is in both languages. */
export const CONNECTION_LOST_HI =
  'यह रिकॉर्डिंग काम नहीं आ सकती। इंटरनेट बहुत देर तक बंद रहा, इसलिए रिकॉर्डिंग मिटा दी गई। नई रिकॉर्डिंग शुरू करें या पर्चा टाइप करें।';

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
  partSent: false,
  hidden: false,
  wasHidden: false,
  vad: 'off',
  trimmed: 0,
  fallback: null,
  draft: null,
};

const outerPhase = (phase: CaptureState['phase']): RecorderPhase => {
  if (phase === 'requesting' || phase === 'recording' || phase === 'paused') return 'recording';
  return phase === 'uploading' || phase === 'extracting' ? 'writing' : 'idle';
};

/** A meter on the live microphone, for as long as it is recording. */
function useMicLevel(controller: CaptureController | null, on: boolean): () => number {
  const meter = useRef<LevelMeter | null>(null);
  const [read] = useState(() => () => meter.current?.read() ?? 0);
  useEffect(() => {
    const stream = on ? controller?.stream : null;
    if (!stream) return;
    const made = createLevelMeter(stream);
    meter.current = made;
    return () => {
      meter.current = null;
      made.stop();
    };
  }, [controller, on]);
  return read;
}

export function AmbientScribeRecorder(props: AmbientScribeRecorderProps) {
  const controller = useController(props);
  const state = useSyncExternalStore(
    (fn) => controller?.subscribe(fn) ?? (() => undefined),
    () => controller?.getState() ?? IDLE,
    () => IDLE,
  );
  const { phase, fallback } = state;
  const getLevel = useMicLevel(controller, phase === 'recording');
  const root = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  const [canRecord] = useState(isRecordingSupported);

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

  // Read when the phase changes, never because the page passed a new function: a draft handed over
  // twice would wipe what the doctor typed after the first time.
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });
  useEffect(() => {
    if (phase === 'done') latest.current.onDraft?.(controller?.getState().draft);
    if (phase === 'fallback') {
      const reason = controller?.getState().fallback;
      if (reason) latest.current.onFallback?.(reason);
    }
    latest.current.onPhase?.(outerPhase(phase));
    // The button that was pressed is gone; keep the keyboard here instead of at the page top.
    if (pressed.current && document.activeElement === document.body) root.current?.focus();
  }, [phase, controller]);
  useEffect(() => () => latest.current.onPhase?.('idle'), []);

  const press = (action: ((c: CaptureController) => Promise<void>) | undefined) => {
    pressed.current = true;
    if (controller && action) void action(controller);
  };
  const medicines = draftMedicineCount(state.draft);
  const open = phase === 'recording' || phase === 'paused';

  return (
    <div
      ref={root}
      tabIndex={-1}
      className="flex min-w-0 flex-col font-soma text-soma-md text-soma-ink focus:outline-none"
      data-scribe-phase={phase}
      data-scribe-vad={state.vad}
      data-scribe-pending={state.pending}
      data-scribe-trimmed={state.trimmed}
    >
      {phase === 'idle' && !canRecord && <p className="py-2">{FALLBACK_TEXT.unsupported}</p>}
      {((phase === 'idle' && canRecord) || phase === 'requesting') && (
        <FilledButton
          busy={phase === 'requesting'}
          busyLabel="Opening the microphone"
          className="self-start"
          onClick={() => press((c) => c.start())}
        >
          Start Recording
        </FilledButton>
      )}

      {open && controller && (
        <RecordingBand
          paused={phase === 'paused'}
          controller={controller}
          getLevel={getLevel}
          onPress={press}
        />
      )}

      {!state.online && (open || phase === 'uploading') && (
        <MessageLine tone="warn" lead="The recording is kept on this device.">
          {phase === 'uploading' && 'Keep this page open. '}
          {state.partSent
            ? 'It is sent if the internet is back within 3 minutes. After that it can’t be used and is deleted.'
            : phase === 'uploading'
              ? 'It is sent when the internet is back, or deleted after 5 minutes.'
              : 'It is sent when the internet is back.'}
        </MessageLine>
      )}

      {state.wasHidden && !state.hidden && phase === 'recording' && (
        <p role="status" className="flex flex-wrap items-center gap-x-6">
          Recording continued while this tab was in the background.
          <WordAction onClick={() => controller?.dismissHiddenNotice()}>OK</WordAction>
        </p>
      )}

      {(phase === 'uploading' || phase === 'extracting') && (
        <p role="status" className="flex min-h-[56px] items-center gap-3 bg-soma-band px-4">
          <Spinner className="text-soma-pen" />
          {phase === 'uploading' ? 'Sending the recording' : 'Writing the prescription'}
        </p>
      )}

      {phase === 'done' && (
        <p role="status" className="py-2">
          {`Draft ready: ${medicines} ${medicines === 1 ? 'medicine' : 'medicines'}. The audio has been deleted.`}
        </p>
      )}

      {phase === 'fallback' && fallback === 'mic_denied' && (
        <div className="flex flex-wrap items-center gap-x-6">
          <p role="alert" className="font-semibold text-soma-red">
            {FALLBACK_TEXT.mic_denied}
          </p>
          <p>Allow it in the address bar of the browser, or type the prescription.</p>
          <WordAction onClick={() => press((c) => c.start())}>Try again</WordAction>
        </div>
      )}
      {phase === 'fallback' && fallback === 'connection_lost' && (
        <div className="flex flex-col items-start gap-2 py-2">
          <div role="alert" className="flex flex-col gap-1 font-semibold text-soma-red">
            <p>{FALLBACK_TEXT.connection_lost}</p>
            <p lang="hi" className="font-devanagari">
              {CONNECTION_LOST_HI}
            </p>
          </div>
          <FilledButton onClick={() => press((c) => c.start())}>Start a new recording</FilledButton>
        </div>
      )}
      {phase === 'fallback' &&
        fallback &&
        fallback !== 'mic_denied' &&
        fallback !== 'connection_lost' && (
          <p role="alert" className="py-2 font-semibold text-soma-red">
            {FALLBACK_TEXT[fallback]}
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
