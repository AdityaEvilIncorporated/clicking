/*
 * Rotating MediaRecorder (T-020): Opus in WebM, ~24 kbps, mono, one recorder per 10-second
 * segment. Restarting the recorder per segment makes every chunk a standalone file, so a chunk
 * that VAD finds silent can be dropped without breaking the others. The gap between segments is
 * a few milliseconds.
 */

export const CHUNK_MS = 10_000;
export const AUDIO_BITS_PER_SECOND = 24_000;
export const PREFERRED_MIME = 'audio/webm;codecs=opus';

export interface Segment {
  blob: Blob;
  /** performance.now()-style clock times of the segment's start and end. */
  startedAt: number;
  endedAt: number;
}

/** The slice of MediaRecorder we use (lets tests pass a fake). */
export interface RecorderLike {
  state: 'inactive' | 'recording' | 'paused';
  ondataavailable: ((ev: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  start(): void;
  stop(): void;
}

export type RecorderFactory = (stream: MediaStream) => RecorderLike;

export function defaultRecorderFactory(): RecorderFactory {
  return (stream) => {
    const MR = globalThis.MediaRecorder;
    const mimeType = MR.isTypeSupported(PREFERRED_MIME) ? PREFERRED_MIME : 'audio/webm';
    return new MR(stream, {
      mimeType,
      audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
    }) as unknown as RecorderLike;
  };
}

export function isRecordingSupported(): boolean {
  return (
    typeof globalThis.MediaRecorder === 'function' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  );
}

export interface RotatingRecorder {
  start(): void;
  /** Ends the current segment (emitting it) and stops starting new ones. */
  pause(): Promise<void>;
  resume(): void;
  /** Ends the current segment now, e.g. when the tab is hidden, and keeps recording. */
  cut(): Promise<void>;
  stop(): Promise<void>;
  readonly active: boolean;
}

export function createRotatingRecorder(opts: {
  stream: MediaStream;
  onSegment: (s: Segment) => void;
  factory?: RecorderFactory;
  chunkMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}): RotatingRecorder {
  const factory = opts.factory ?? defaultRecorderFactory();
  const chunkMs = opts.chunkMs ?? CHUNK_MS;
  const now = opts.now ?? (() => performance.now());
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let current: {
    rec: RecorderLike;
    startedAt: number;
    done: Promise<void>;
    timer: unknown;
  } | null = null;
  let running = false;

  const begin = () => {
    const rec = factory(opts.stream);
    const startedAt = now();
    const parts: Blob[] = [];
    let resolveDone: () => void = () => undefined;
    const done = new Promise<void>((r) => (resolveDone = r));
    rec.ondataavailable = (ev) => {
      if (ev.data.size > 0) parts.push(ev.data);
    };
    rec.onstop = () => {
      const blob = new Blob(parts, { type: 'audio/webm' });
      if (blob.size > 0) opts.onSegment({ blob, startedAt, endedAt: now() });
      resolveDone();
    };
    rec.start();
    const timer = setTimer(() => void rotate(), chunkMs);
    current = { rec, startedAt, done, timer };
  };

  const end = async () => {
    const c = current;
    if (!c) return;
    current = null;
    clearTimer(c.timer);
    if (c.rec.state !== 'inactive') c.rec.stop();
    await c.done;
  };

  const rotate = async () => {
    const c = current;
    if (!c || !running) return;
    // Start the next segment first so the gap stays tiny, then close the old one.
    current = null;
    clearTimer(c.timer);
    begin();
    if (c.rec.state !== 'inactive') c.rec.stop();
    await c.done;
  };

  return {
    get active() {
      return running;
    },
    start() {
      if (running) return;
      running = true;
      begin();
    },
    async pause() {
      running = false;
      await end();
    },
    resume() {
      if (running) return;
      running = true;
      begin();
    },
    async cut() {
      if (running) await rotate();
    },
    async stop() {
      running = false;
      await end();
    },
  };
}
