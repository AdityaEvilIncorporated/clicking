import { useEffect, useRef } from 'react';
import { formatElapsedTime } from '../motion/ScribeRecordingBar';
import { cn } from '../utils/cn';
import { useReducedMotion, useTabHidden } from './useMotion';

const REST = 0.14;
const SAMPLE_MS = 70;

/** Bar height, as a share of the full bar, for a microphone level from 0 to 1. */
export function barScale(level: number): number {
  const safe = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
  return REST + (1 - REST) * safe;
}

export interface RecordingBarsProps {
  /** Current microphone level, 0 to 1. Read on a timer; it does not redraw React. */
  getLevel: () => number;
  paused?: boolean;
  bars?: number;
  height?: number;
  className?: string;
}

/** The newest level enters on the right. Only transform changes. */
export function RecordingBars({
  getLevel,
  paused = false,
  bars = 32,
  height = 34,
  className,
}: RecordingBarsProps) {
  const root = useRef<HTMLSpanElement>(null);
  const level = useRef(getLevel);
  const hidden = useTabHidden();
  const reduced = useReducedMotion();

  useEffect(() => {
    level.current = getLevel;
  }, [getLevel]);

  useEffect(() => {
    const els = root.current ? (Array.from(root.current.children) as HTMLElement[]) : [];
    if (paused || reduced) {
      for (const el of els) el.style.transform = `scaleY(${paused ? REST : 0.5})`;
      return;
    }
    if (hidden) return;
    const history = new Array<number>(els.length).fill(0);
    let frame = 0;
    let last = 0;
    const draw = (now: number) => {
      if (now - last >= SAMPLE_MS) {
        last = now;
        history.shift();
        history.push(level.current());
        els.forEach((el, i) => {
          el.style.transform = `scaleY(${barScale(history[i] ?? 0).toFixed(3)})`;
        });
      }
      frame = window.requestAnimationFrame(draw);
    };
    frame = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(frame);
  }, [paused, reduced, hidden, bars]);

  return (
    <span
      ref={root}
      aria-hidden="true"
      className={cn('flex min-w-0 items-center justify-between overflow-hidden', className)}
      style={{ height }}
    >
      {Array.from({ length: bars }, (_, i) => (
        <span
          key={i}
          className="w-[3px] shrink-0 bg-soma-pen"
          style={{ height, transform: `scaleY(${REST})` }}
        />
      ))}
    </span>
  );
}

export interface RecordingTimerProps {
  /** Recorded time so far, in milliseconds, without paused time. */
  getElapsedMs: () => number;
  className?: string;
}

/** Writes its own text; the screen around it is not redrawn. */
export function RecordingTimer({ getElapsedMs, className }: RecordingTimerProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const elapsed = useRef(getElapsedMs);
  const hidden = useTabHidden();

  useEffect(() => {
    elapsed.current = getElapsedMs;
  }, [getElapsedMs]);

  useEffect(() => {
    if (hidden) return;
    const write = () => {
      const text = formatElapsedTime(elapsed.current() / 1000);
      if (ref.current && ref.current.textContent !== text) ref.current.textContent = text;
    };
    write();
    const timer = window.setInterval(write, 250);
    return () => window.clearInterval(timer);
  }, [hidden]);

  return (
    <span ref={ref} role="timer" className={cn('font-soma text-soma-lg tabular-nums', className)}>
      00:00
    </span>
  );
}
