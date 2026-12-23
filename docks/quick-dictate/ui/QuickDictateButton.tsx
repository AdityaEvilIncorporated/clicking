import type { RxDraft } from '@clinic-os/schemas';
import type { ScribeDraft } from '@clinic-os/scribe';
import { AlertCircle, Check, Loader2, Mic, Square } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createEmptyRxDraft, mergeDictatedDraft } from '../api/merge';

export const QUICK_DICTATE_MAX_SECONDS = 60;
const OPUS_BITRATE_BPS = 24_000;

export type DictatePhase = 'idle' | 'recording' | 'processing' | 'done' | 'error';

export interface QuickDictateMergedEvent {
  draft: ScribeDraft;
  mergedRx: RxDraft;
  clipId: string;
  wipedAt: string;
}

export interface QuickDictateButtonProps {
  /** Active encounter UUID. Button is disabled until an encounter is open. */
  encounterId?: string | null;
  /** Doctor's current working RxDraft; dictated fields merge in without wiping manual edits. */
  currentDraft?: RxDraft;
  /** Called once the clip is extracted, merged, and wiped on the server. */
  onMergedDraft?: (result: QuickDictateMergedEvent) => void;
  /** Called with a machine-readable error code (never PII) on failure. */
  onError?: (code: string) => void;
  /** Max clip duration in seconds (clamped to 1..60, default 60). */
  maxSeconds?: number;
  /** Disable interaction externally (e.g. while prescription is locked). */
  disabled?: boolean;
  /** Optional fetch override for tests. */
  fetcher?: typeof fetch;
}

const PREFERRED_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/ogg',
];

function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return 'audio/webm';
  }
  for (const candidate of PREFERRED_MIME_TYPES) {
    if (MediaRecorder.isTypeSupported(candidate)) return candidate;
  }
  return 'audio/webm';
}

export function errorMessageForCode(code: string): string {
  switch (code) {
    case 'mic_denied':
      return 'Microphone access denied. Allow mic permission in browser settings or type manually.';
    case 'mic_not_found':
      return 'No microphone detected on this device.';
    case 'unsupported_browser':
      return 'Audio recording is unavailable in this browser.';
    case 'clip_too_long':
      return 'Clip exceeded 60 s limit. Record a shorter clip.';
    case 'clip_too_large':
      return 'Audio clip exceeded 512 KB limit.';
    case 'extraction_unavailable':
      return 'Dictation extraction is temporarily unavailable.';
    case 'consent_required':
      return 'The patient has not agreed to voice recording, or has withdrawn. Type the prescription instead.';
    case 'role_not_allowed':
      return 'Only a doctor or the clinic owner can dictate.';
    case 'empty_clip':
      return 'No audio captured. Try speaking again.';
    default:
      return 'Could not process dictation clip. Try again or type manually.';
  }
}

function classifyMicError(err: unknown): string {
  const name =
    err !== null && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name ?? '')
      : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return 'mic_denied';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'mic_not_found';
  }
  return 'mic_error';
}

/**
 * Compact push-to-talk / tap-to-record Quick Dictation pill button (T-023).
 * Records up to 60 s Opus audio at 24 kbps, auto-stops at 60 s, uploads ephemerally to
 * POST /api/d/quick-dictate/encounters/:id/dictate, and merges into the current draft.
 */
export function QuickDictateButton({
  encounterId = null,
  currentDraft,
  onMergedDraft,
  onError,
  maxSeconds = QUICK_DICTATE_MAX_SECONDS,
  disabled = false,
  fetcher,
}: QuickDictateButtonProps) {
  const clampedMax = Math.max(1, Math.min(QUICK_DICTATE_MAX_SECONDS, Math.floor(maxSeconds)));
  const [phase, setPhase] = useState<DictatePhase>('idle');
  const [remainingSec, setRemainingSec] = useState<number>(clampedMax);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number>(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mountedRef = useRef(true);
  const currentDraftRef = useRef<RxDraft | undefined>(currentDraft);
  currentDraftRef.current = currentDraft;

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const releaseMedia = useCallback(() => {
    stopTimer();
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
    }
    recorderRef.current = null;
  }, [stopTimer]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const rec = recorderRef.current;
      if (rec && rec.state !== 'inactive') {
        try {
          rec.stop();
        } catch {
          // Ignore stop errors during unmount cleanup.
        }
      }
      releaseMedia();
      chunksRef.current = [];
    };
  }, [releaseMedia]);

  const reportError = useCallback(
    (code: string) => {
      if (!mountedRef.current) return;
      setPhase('error');
      setErrorCode(code);
      onError?.(code);
    },
    [onError],
  );

  const uploadClip = useCallback(
    async (blob: Blob, durationMs: number) => {
      if (!encounterId) {
        reportError('invalid_request');
        return;
      }
      if (blob.size === 0) {
        reportError('empty_clip');
        return;
      }
      setPhase('processing');
      setErrorCode(null);
      const boundedDuration = Math.max(0, Math.min(clampedMax * 1000, Math.round(durationMs)));
      const contentType = (blob.type || 'audio/webm').split(';')[0]?.trim() || 'audio/webm';
      const doFetch =
        fetcher ??
        ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));

      try {
        const res = await doFetch(
          `/api/d/quick-dictate/encounters/${encodeURIComponent(encounterId)}/dictate?durationMs=${boundedDuration}`,
          {
            method: 'POST',
            headers: { 'content-type': contentType },
            body: blob,
            credentials: 'same-origin',
          },
        );
        const payload = (await res.json().catch(() => null)) as {
          ok?: boolean;
          clipId?: string;
          draft?: ScribeDraft;
          wipedAt?: string;
          error?: string;
        } | null;

        if (!res.ok || !payload?.ok || !payload.draft || !payload.clipId || !payload.wipedAt) {
          reportError(typeof payload?.error === 'string' ? payload.error : 'extraction_failed');
          return;
        }

        const base = currentDraftRef.current ?? createEmptyRxDraft();
        const mergedRx = mergeDictatedDraft(base, payload.draft);
        if (!mountedRef.current) return;
        setPhase('done');
        setRemainingSec(clampedMax);
        onMergedDraft?.({
          draft: payload.draft,
          mergedRx,
          clipId: payload.clipId,
          wipedAt: payload.wipedAt,
        });
      } catch {
        reportError('network_error');
      }
    },
    [clampedMax, encounterId, fetcher, onMergedDraft, reportError],
  );

  const stopRecording = useCallback(() => {
    stopTimer();
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    }
  }, [stopTimer]);

  const startRecording = useCallback(async () => {
    if (disabled || !encounterId) return;
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      reportError('unsupported_browser');
      return;
    }

    setErrorCode(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mountedRef.current) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      streamRef.current = stream;
      chunksRef.current = [];

      const mimeType = pickMimeType();
      const recorder = new MediaRecorder(stream, {
        mimeType,
        audioBitsPerSecond: OPUS_BITRATE_BPS,
      });
      recorderRef.current = recorder;

      recorder.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const elapsedMs = Date.now() - startedAtRef.current;
        const collected = chunksRef.current;
        chunksRef.current = [];
        releaseMedia();
        if (!mountedRef.current) return;
        const blob = new Blob(collected, { type: recorder.mimeType || mimeType });
        void uploadClip(blob, elapsedMs);
      };

      startedAtRef.current = Date.now();
      setRemainingSec(clampedMax);
      setPhase('recording');
      recorder.start();

      timerRef.current = setInterval(() => {
        const elapsedSec = Math.floor((Date.now() - startedAtRef.current) / 1000);
        const left = Math.max(0, clampedMax - elapsedSec);
        if (mountedRef.current) setRemainingSec(left);
        if (left <= 0) {
          stopRecording();
        }
      }, 250);
    } catch (err) {
      releaseMedia();
      reportError(classifyMicError(err));
    }
  }, [clampedMax, disabled, encounterId, releaseMedia, reportError, stopRecording, uploadClip]);

  const handleClick = () => {
    if (phase === 'recording') {
      stopRecording();
    } else if (phase !== 'processing') {
      void startRecording();
    }
  };

  const isDisabled = disabled || !encounterId || phase === 'processing';
  const buttonStyle =
    phase === 'recording'
      ? 'bg-red-600 text-white hover:bg-red-700'
      : phase === 'processing'
        ? 'bg-ai-indigo text-white'
        : 'bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover';

  return (
    <div className="inline-flex flex-col items-start gap-1.5" data-quick-dictate-control="">
      <button
        type="button"
        onClick={handleClick}
        disabled={isDisabled}
        aria-pressed={phase === 'recording'}
        aria-label={
          phase === 'recording'
            ? `Stop quick dictation (${remainingSec}s left)`
            : 'Quick Dictate up to 60 seconds'
        }
        className={`inline-flex items-center gap-2 min-h-[40px] px-4 rounded-full font-label text-label-sm transition-colors duration-state-change disabled:opacity-50 disabled:cursor-not-allowed ${buttonStyle}`}
      >
        {phase === 'recording' ? (
          <>
            <Square className="w-4 h-4 fill-current" aria-hidden="true" />
            <span>Stop</span>
            <span
              className="font-mono tabular-nums text-xs px-1.5 py-0.5 rounded bg-black/20"
              data-quick-dictate-timer=""
            >
              {`${remainingSec}s`}
            </span>
          </>
        ) : phase === 'processing' ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            <span>Extracting…</span>
          </>
        ) : phase === 'done' ? (
          <>
            <Check className="w-4 h-4" aria-hidden="true" />
            <span>Dictate Again</span>
            <span className="font-mono tabular-nums text-xs opacity-80">{`${clampedMax}s`}</span>
          </>
        ) : (
          <>
            <Mic className="w-4 h-4" aria-hidden="true" />
            <span>Quick Dictate</span>
            <span className="font-mono tabular-nums text-xs opacity-80">{`${clampedMax}s`}</span>
          </>
        )}
      </button>

      {errorCode && (
        <p
          role="alert"
          data-quick-dictate-error={errorCode}
          className="inline-flex items-center gap-1.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md px-2.5 py-1"
        >
          <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{errorMessageForCode(errorCode)}</span>
        </p>
      )}
    </div>
  );
}
