import { useEffect, useRef } from 'react';
import { Mic, Pause, Play } from 'lucide-react';
import { cn } from '../utils/cn';

export type ScribeRecordingState = 'idle' | 'recording' | 'paused';

export interface ScribeRecordingBarProps {
  state: ScribeRecordingState;
  /** Elapsed recording time in whole seconds (formatted MM:SS with tabular-nums). */
  elapsedSeconds?: number;
  /** Optional Web Audio AnalyserNode for live 60fps 5-bar mic amplitude meter. */
  analyserNode?: AnalyserNode | null;
  onStart?: () => void;
  onPause?: () => void;
  onResume?: () => void;
  onFinish?: () => void;
  startLabel?: string;
  finishLabel?: string;
  className?: string;
}

const WAVE_BAR_CONFIG = [
  { heightClass: 'h-3', delayMs: 0 },
  { heightClass: 'h-4', delayMs: 160 },
  { heightClass: 'h-2.5', delayMs: 320 },
  { heightClass: 'h-4', delayMs: 220 },
  { heightClass: 'h-2', delayMs: 80 },
] as const;

export function formatElapsedTime(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function ScribeRecordingBar({
  state,
  elapsedSeconds = 0,
  analyserNode = null,
  onStart,
  onPause,
  onResume,
  onFinish,
  startLabel = 'Start Recording',
  finishLabel = 'Finish',
  className,
}: ScribeRecordingBarProps) {
  const barRefs = useRef<Array<HTMLSpanElement | null>>([]);

  useEffect(() => {
    if (state !== 'recording' || !analyserNode || typeof window === 'undefined') {
      return;
    }

    const prefersReduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      return;
    }

    const freqData = new Uint8Array(analyserNode.frequencyBinCount);
    const binSpan = Math.max(1, Math.floor(freqData.length / WAVE_BAR_CONFIG.length));
    let rafId = 0;

    const tick = () => {
      analyserNode.getByteFrequencyData(freqData);
      for (let i = 0; i < WAVE_BAR_CONFIG.length; i += 1) {
        const el = barRefs.current[i];
        if (!el) continue;
        let sum = 0;
        const start = i * binSpan;
        for (let b = start; b < start + binSpan && b < freqData.length; b += 1) {
          sum += freqData[b] ?? 0;
        }
        const normalized = sum / (binSpan * 255);
        const scale = Math.max(0.3, Math.min(1, 0.3 + normalized * 0.9));
        el.style.transform = `scaleY(${scale.toFixed(2)})`;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      for (const el of barRefs.current) {
        if (el) el.style.transform = '';
      }
    };
  }, [state, analyserNode]);

  if (state === 'idle') {
    return (
      <button
        type="button"
        onClick={onStart}
        className={cn(
          'inline-flex items-center gap-gutter-sm min-h-[40px] px-gutter-lg rounded-full',
          'bg-ai-indigo text-light-on-secondary hover:bg-ai-indigo/90',
          'font-label text-label-sm',
          'transition-all duration-surface-enter ease-surface-enter active:scale-[0.98]',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ai-indigo focus-visible:ring-offset-2',
          className,
        )}
      >
        <Mic className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>{startLabel}</span>
      </button>
    );
  }

  const isRecording = state === 'recording';
  const useCssWave = isRecording && !analyserNode;

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'inline-flex items-center gap-gutter-md min-h-[40px] pl-gutter-md pr-gutter-xs py-gutter-xs rounded-full',
        'bg-ai-indigo text-light-on-secondary',
        'transition-all duration-surface-enter ease-surface-enter',
        className,
      )}
    >
      <span
        className={cn(
          'w-2 h-2 rounded-full bg-light-surface shrink-0',
          isRecording ? 'anim-breathe' : 'opacity-60',
        )}
        aria-hidden="true"
      />
      <span className="font-label text-label-sm">{isRecording ? 'Listening' : 'Paused'}</span>

      {/* 5-bar calm audio waveform — live AnalyserNode or GPU-only CSS fallback */}
      <div className="flex items-center gap-1 h-4 px-gutter-xs" aria-hidden="true">
        {WAVE_BAR_CONFIG.map((bar, idx) => (
          <span
            key={idx}
            ref={(el) => {
              barRefs.current[idx] = el;
            }}
            style={useCssWave ? { animationDelay: `${bar.delayMs}ms` } : undefined}
            className={cn(
              'w-0.5 rounded-full bg-light-surface origin-center',
              bar.heightClass,
              useCssWave ? 'anim-wave' : !isRecording ? 'scale-y-[0.35] opacity-60' : '',
            )}
          />
        ))}
      </div>

      <span className="font-mono text-mono-sm tabular-nums pr-gutter-xs">
        {formatElapsedTime(elapsedSeconds)}
      </span>

      {(onPause || onResume) && (
        <button
          type="button"
          onClick={isRecording ? onPause : onResume}
          aria-label={isRecording ? 'Pause recording' : 'Resume recording'}
          className={cn(
            'w-8 h-8 rounded-full inline-flex items-center justify-center',
            'bg-light-surface/15 text-light-on-secondary hover:bg-light-surface/25',
            'transition-colors duration-state-change ease-state-change active:scale-[0.98]',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-light-surface',
          )}
        >
          {isRecording ? (
            <Pause className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </button>
      )}

      <button
        type="button"
        onClick={onFinish}
        className={cn(
          'min-h-[32px] px-gutter-md rounded-full',
          'bg-light-surface text-ai-indigo hover:bg-ai-indigo-soft',
          'font-label text-label-sm',
          'transition-colors duration-state-change ease-state-change active:scale-[0.98]',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-light-surface',
        )}
      >
        {finishLabel}
      </button>
    </div>
  );
}
