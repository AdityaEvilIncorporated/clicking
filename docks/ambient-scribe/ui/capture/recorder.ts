/*
 * Rotating MediaRecorder (T-020): Opus in WebM, ~24 kbps, mono, one recorder per 10-second
 * segment. Restarting the recorder per segment makes every chunk a standalone file, so a chunk
 * that VAD finds silent can be dropped without breaking the others. A new recorder needs a moment
 * before it hears anything (up to 30 ms measured in Chromium), so two segments overlap by
 * OVERLAP_MS: a sound at the join may be in both, never in neither.
 */

export const CHUNK_MS = 10_000;
export const OVERLAP_MS = 100;
export const AUDIO_BITS_PER_SECOND = 24_000;
export const PREFERRED_MIME = 'audio/webm;codecs=opus';
const PLAIN_MIME = 'audio/webm';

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
    const mimeType = MR.isTypeSupported(PREFERRED_MIME) ? PREFERRED_MIME : PLAIN_MIME;
    return new MR(stream, {
      mimeType,
      audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
    }) as unknown as RecorderLike;
  };
}

/** WebM only: the server joins the pieces as WebM. Safari can make it from iOS 18.4 (T-125). */
export function isRecordingSupported(): boolean {
  return (
    typeof globalThis.MediaRecorder === 'function' &&
    [PREFERRED_MIME, PLAIN_MIME].some((t) => globalThis.MediaRecorder.isTypeSupported(t)) &&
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
  /** The segment that goes on for OVERLAP_MS after the next one has started. */
  let closing: { finish: () => void; done: Promise<void> } | null = null;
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

  /** Ends everything now, oldest first, so the segments arrive in order. */
  const end = async () => {
    const old = closing;
    old?.finish();
    const c = current;
    current = null;
    if (c) {
      clearTimer(c.timer);
      if (c.rec.state !== 'inactive') c.rec.stop();
    }
    await Promise.all([old?.done, c?.done]);
  };

  const rotate = async () => {
    // A second request within the overlap: the segment that just started is short enough.
    if (closing) return closing.done;
    const c = current;
    if (!c || !running) return;
    clearTimer(c.timer);
    begin();
    const finish = () => {
      clearTimer(timer);
      if (c.rec.state !== 'inactive') c.rec.stop();
    };
    const timer = setTimer(finish, Math.min(OVERLAP_MS, chunkMs / 10));
    const mine = { finish, done: c.done };
    closing = mine;
    await c.done;
    if (closing === mine) closing = null;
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
