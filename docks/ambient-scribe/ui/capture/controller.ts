import type { BufferedSession, ChunkBuffer } from './buffer';
import {
  createRotatingRecorder,
  isRecordingSupported,
  type RecorderFactory,
  type RotatingRecorder,
  type Segment,
} from './recorder';
import { isRefusalCode, type RefusalCode, type ScribeTransport } from './transport';
import { FINISH_UPLOAD_WINDOW_MS, sweepExpiredSessions, wipeLocalSession } from './expiry';
import { drainSession } from './uploader';
import type { SpeechDetector, SpeechMonitor } from './vad';

/*
 * Capture controller (T-020): mic → rotating recorder → VAD gate → encrypted IndexedDB buffer →
 * ordered uploads → Finish (extraction) → wipe. Framework-free; the React component subscribes.
 *
 * Wipe rules on this side (AGENTS A1.3):
 *  - a chunk leaves IndexedDB as soon as the server confirms it;
 *  - Discard clears the buffer at once and tells the server to wipe;
 *  - after Finish, if the audio can't be uploaded within FINISH_UPLOAD_WINDOW_MS (5 min), the
 *    buffer is cleared anyway and the consult falls back to Quick Dictation / manual entry;
 *  - on load (and on every app load, ui/index.ts), sessions finished ≥ 5 min ago or abandoned
 *    (no activity for 10 min) are cleared before anything else (expiry.ts);
 *  - while a session is open (recording or paused) a keepalive goes to the server every 60 s, so
 *    its sweeper keeps the audio; once the browser goes quiet the server wipes it ≤ 5 min later.
 * No audio, transcript or draft content is ever logged.
 */

export { FINISH_UPLOAD_WINDOW_MS };
/** Keepalive period while a session is open (matches KEEPALIVE_MS on the server). */
export const KEEPALIVE_MS = 60_000;

export type FallbackReason =
  | 'mic_denied'
  | 'no_mic'
  | 'unsupported'
  | 'upload_timeout'
  | 'session_closed'
  | 'no_speech'
  | 'extraction_unavailable'
  | 'extraction_failed'
  | RefusalCode;

/** Why the server closed the session, as something the screen can explain. */
const closedReason = (code: string): FallbackReason =>
  isRefusalCode(code) ? code : 'session_closed';

export type VadStatus = 'off' | 'loading' | 'on' | 'failed';

export type CapturePhase =
  'idle' | 'requesting' | 'recording' | 'paused' | 'uploading' | 'extracting' | 'done' | 'fallback';

export interface CaptureState {
  phase: CapturePhase;
  sessionId: string | null;
  elapsedMs: number;
  /** Chunks waiting in the encrypted buffer. */
  pending: number;
  online: boolean;
  /** The tab is hidden while recording (recording continues; we warn when it comes back). */
  hidden: boolean;
  wasHidden: boolean;
  vad: VadStatus;
  /** Silent chunks dropped before upload. */
  trimmed: number;
  fallback: FallbackReason | null;
  draft: unknown;
}

export interface ControllerDeps {
  encounterId: string;
  buffer: ChunkBuffer;
  transport: ScribeTransport;
  getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream>;
  recorderFactory?: RecorderFactory;
  /** Loads the VAD; omit or set trimSilence=false to upload untrimmed. */
  loadDetector?: () => Promise<SpeechDetector>;
  startMonitor?: (stream: MediaStream, d: SpeechDetector) => Promise<SpeechMonitor>;
  trimSilence?: boolean;
  newId?: () => string;
  now?: () => number;
  /** Monotonic clock shared by recorder and VAD. */
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
  chunkMs?: number;
  isOnline?: () => boolean;
  supported?: () => boolean;
  keepaliveMs?: number;
}

export const AUDIO_CONSTRAINTS: MediaStreamConstraints = {
  audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  video: false,
};

const initial = (online: boolean): CaptureState => ({
  phase: 'idle',
  sessionId: null,
  elapsedMs: 0,
  pending: 0,
  online,
  hidden: false,
  wasHidden: false,
  vad: 'off',
  trimmed: 0,
  fallback: null,
  draft: null,
});

export interface CaptureController {
  getState(): CaptureState;
  subscribe(fn: (s: CaptureState) => void): () => void;
  /** Clears expired sessions and resumes uploads / Finish for this encounter after a reload. */
  restore(): Promise<void>;
  start(): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  finish(): Promise<void>;
  discard(): Promise<void>;
  setHidden(hidden: boolean): Promise<void>;
  setOnline(online: boolean): void;
  dismissHiddenNotice(): void;
  /** Stops the mic and timers (component unmount). Buffered chunks stay for the next load. */
  dispose(): Promise<void>;
  /** The live mic stream while recording (for the level meter). */
  readonly stream: MediaStream | null;
}

export function createCaptureController(deps: ControllerDeps): CaptureController {
  const now = deps.now ?? (() => Date.now());
  const clock = deps.clock ?? (() => performance.now());
  const isOnline =
    deps.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const getUserMedia =
    deps.getUserMedia ?? ((c: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(c));
  const supported = deps.supported ?? isRecordingSupported;

  let state = initial(isOnline());
  const listeners = new Set<(s: CaptureState) => void>();
  const set = (patch: Partial<CaptureState>) => {
    state = { ...state, ...patch };
    for (const l of listeners) l(state);
  };

  let wake: (() => void) | null = null;
  const sleep =
    deps.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          wake = null;
          resolve();
        }, ms);
        wake = () => {
          clearTimeout(t);
          wake = null;
          resolve();
        };
      }));

  let stream: MediaStream | null = null;
  let recorder: RotatingRecorder | null = null;
  let monitor: SpeechMonitor | null = null;
  let segmentStartedAt = 0;
  let accumulatedMs = 0;
  let tick: ReturnType<typeof setInterval> | null = null;
  let alive: ReturnType<typeof setInterval> | null = null;
  let disposed = false;
  let draining: Promise<unknown> | null = null;
  /** The session the server refused; its fallback message must not be replaced by Finish. */
  let rejectedId: string | null = null;
  const abort = { aborted: false };
  /** Stops only the background drain (Finish takes over with its own 5-minute deadline). */
  let bgAbort = { aborted: false };
  let writes = Promise.resolve();

  const uploaderDeps = {
    buffer: deps.buffer,
    transport: deps.transport,
    sleep,
    now,
    onProgress: (pending: number) => set({ pending }),
  };

  const elapsed = () => accumulatedMs + (recorder?.active ? clock() - segmentStartedAt : 0);

  const startTick = () => {
    if (tick) return;
    tick = setInterval(() => set({ elapsedMs: elapsed() }), 1_000);
  };
  const stopTick = () => {
    if (tick) clearInterval(tick);
    tick = null;
  };

  /** Keepalive while the session is open; a 'closed' answer means the server already wiped it. */
  const startKeepalive = (sessionId: string) => {
    if (alive) return;
    const ping = async () => {
      if (
        state.sessionId !== sessionId ||
        (state.phase !== 'recording' && state.phase !== 'paused')
      )
        return;
      const r = await deps.transport
        .keepalive(deps.encounterId, sessionId)
        .catch(() => 'later' as const);
      if (r === 'ok')
        await deps.buffer.updateSession(sessionId, { lastActivityAt: now() }).catch(() => null);
      if (r !== 'ok' && r !== 'later' && state.sessionId === sessionId)
        await closeRejected(sessionId, closedReason(r));
    };
    alive = setInterval(() => void ping(), deps.keepaliveMs ?? KEEPALIVE_MS);
  };
  const stopKeepalive = () => {
    if (alive) clearInterval(alive);
    alive = null;
  };

  const releaseMic = async () => {
    await monitor?.stop().catch(() => undefined);
    monitor = null;
    for (const t of stream?.getTracks() ?? []) t.stop();
    stream = null;
  };

  /** Background upload while recording; Finish awaits it. */
  const kickDrain = (sessionId: string) => {
    if (draining || disposed) return;
    const signal = {
      get aborted() {
        return abort.aborted || mine.aborted;
      },
    };
    const mine = bgAbort;
    draining = drainSession(uploaderDeps, sessionId, { signal })
      .then(async (r) => {
        if (r.kind === 'rejected' && r.code !== 'session_gone')
          await closeRejected(sessionId, closedReason(r.code));
      })
      .finally(() => {
        draining = null;
      });
  };

  const closeRejected = async (sessionId: string, fallback: FallbackReason) => {
    rejectedId = sessionId;
    stopKeepalive();
    await recorder?.stop();
    recorder = null;
    stopTick();
    await releaseMic();
    await deps.buffer.clearSession(sessionId);
    set({ phase: 'fallback', fallback, pending: 0 });
  };

  const onSegment = (sessionId: string) => (seg: Segment) => {
    writes = writes.then(async () => {
      try {
        const keep =
          !monitor || monitor.failed ? true : await monitor.hadSpeech(seg.startedAt, seg.endedAt);
        if (monitor?.failed && state.vad === 'on') set({ vad: 'failed' });
        const s = await deps.buffer.getSession(sessionId);
        if (!s?.key) return;
        const seq = s.nextSeq;
        await deps.buffer.updateSession(sessionId, {
          nextSeq: seq + 1,
          elapsedMs: elapsed(),
          lastActivityAt: now(),
        });
        if (!keep) {
          set({ trimmed: state.trimmed + 1 });
          return;
        }
        const bytes = new Uint8Array(await seg.blob.arrayBuffer());
        await deps.buffer.putChunk(sessionId, seq, bytes, now());
        set({ pending: state.pending + 1 });
        kickDrain(sessionId);
      } catch {
        // IndexedDB full or blocked: nothing safe to do but skip the chunk. No details logged.
      }
    });
  };

  const openMic = async (sessionId: string) => {
    stream = await getUserMedia(AUDIO_CONSTRAINTS);
    if (deps.trimSilence !== false && deps.loadDetector && deps.startMonitor) {
      set({ vad: 'loading' });
      const load = deps.loadDetector;
      const startMonitor = deps.startMonitor;
      const s = stream;
      // VAD loads in the background; segments recorded before it is ready upload untrimmed.
      void (async () => {
        try {
          const detector = await load();
          if (!stream || stream !== s) return;
          monitor = await startMonitor(s, detector);
          set({ vad: 'on' });
        } catch {
          set({ vad: 'failed' }); // fallback: upload untrimmed
        }
      })();
    }
    recorder = createRotatingRecorder({
      stream,
      onSegment: onSegment(sessionId),
      ...(deps.recorderFactory ? { factory: deps.recorderFactory } : {}),
      ...(deps.chunkMs ? { chunkMs: deps.chunkMs } : {}),
      now: clock,
    });
    segmentStartedAt = clock();
    recorder.start();
    startTick();
  };

  const micError = (err: unknown): FallbackReason => {
    const name =
      err && typeof err === 'object' && 'name' in err
        ? String((err as { name: unknown }).name)
        : '';
    if (name === 'NotAllowedError' || name === 'SecurityError') return 'mic_denied';
    if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'NotReadableError')
      return 'no_mic';
    return 'no_mic';
  };

  /** Upload the rest, then ask the server to extract. Clears the buffer in every outcome. */
  const completeFinish = async (session: BufferedSession) => {
    if (rejectedId === session.sessionId) return;
    const finishedAt = session.finishedAt ?? now();
    const until = finishedAt + FINISH_UPLOAD_WINDOW_MS;
    stopKeepalive();
    set({ phase: 'uploading', sessionId: session.sessionId });
    bgAbort.aborted = true;
    wake?.();
    await draining;
    if (rejectedId === session.sessionId) return;
    bgAbort = { aborted: false };
    const drained = await drainSession(uploaderDeps, session.sessionId, { until, signal: abort });
    if (abort.aborted) return;
    if (drained.kind !== 'drained') {
      await wipeLocal(session, true);
      set({
        phase: 'fallback',
        fallback: drained.kind === 'stopped' ? 'upload_timeout' : closedReason(drained.code),
        pending: 0,
      });
      return;
    }
    const fresh = (await deps.buffer.getSession(session.sessionId)) ?? session;
    if (fresh.uploadedSeqs.length === 0) {
      await wipeLocal(fresh, true);
      set({ phase: 'fallback', fallback: 'no_speech', pending: 0 });
      return;
    }
    set({ phase: 'extracting' });
    for (let attempt = 0; ; attempt += 1) {
      const out = await deps.transport.finish(
        fresh.encounterId,
        fresh.sessionId,
        fresh.uploadedSeqs,
      );
      if (out.ok) {
        await deps.buffer.clearSession(fresh.sessionId);
        set({ phase: 'done', draft: out.draft, pending: 0 });
        return;
      }
      if (out.retry && now() < until) {
        await sleep(Math.min(30_000, 1_000 * 2 ** attempt));
        continue;
      }
      // The server has wiped (or will within minutes); our copy goes now.
      await wipeLocal(fresh, !out.retry ? false : true);
      const code = !out.retry ? out.code : 'upload_timeout';
      const reason: FallbackReason =
        code === 'extraction_unavailable'
          ? 'extraction_unavailable'
          : code === 'extraction_failed'
            ? 'extraction_failed'
            : code === 'upload_timeout'
              ? 'upload_timeout'
              : closedReason(code);
      set({ phase: 'fallback', fallback: reason, pending: 0 });
      return;
    }
  };

  const wipeLocal = (session: BufferedSession, tellServer: boolean) =>
    wipeLocalSession(
      { buffer: deps.buffer, transport: deps.transport, now: now() },
      session,
      tellServer,
    );

  const controller: CaptureController = {
    get stream() {
      return stream;
    },
    getState: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    async restore() {
      const live = await sweepExpiredSessions({
        buffer: deps.buffer,
        transport: deps.transport,
        now: now(),
      });
      for (const s of live) {
        if (s.encounterId !== deps.encounterId) continue;
        if (s.status === 'finished') {
          await completeFinish(s);
          return;
        }
        // Interrupted recording (reload, crash): upload what we have, let the doctor resume.
        accumulatedMs = s.elapsedMs;
        set({ phase: 'paused', sessionId: s.sessionId, elapsedMs: s.elapsedMs });
        kickDrain(s.sessionId);
        startKeepalive(s.sessionId);
        return;
      }
    },

    async start() {
      if (state.phase !== 'idle' && state.phase !== 'fallback' && state.phase !== 'done') return;
      if (!supported()) {
        set({ phase: 'fallback', fallback: 'unsupported' });
        return;
      }
      set({ ...initial(isOnline()), phase: 'requesting' });
      const sessionId = newId();
      try {
        await deps.buffer.createSession({ sessionId, encounterId: deps.encounterId, now: now() });
        accumulatedMs = 0;
        await openMic(sessionId);
        set({ phase: 'recording', sessionId });
        startKeepalive(sessionId);
      } catch (err) {
        await releaseMic();
        await deps.buffer.clearSession(sessionId).catch(() => undefined);
        set({ phase: 'fallback', fallback: micError(err), sessionId: null });
      }
    },

    async pause() {
      if (state.phase !== 'recording' || !recorder) return;
      accumulatedMs = elapsed();
      await recorder.pause();
      stopTick();
      set({ phase: 'paused', elapsedMs: accumulatedMs });
    },

    async resume() {
      if (state.phase !== 'paused' || !state.sessionId) return;
      if (!recorder) {
        // After a reload the mic has to be opened again.
        try {
          await openMic(state.sessionId);
        } catch (err) {
          set({ phase: 'fallback', fallback: micError(err) });
          return;
        }
      } else {
        segmentStartedAt = clock();
        recorder.resume();
        startTick();
      }
      set({ phase: 'recording' });
    },

    async finish() {
      const sessionId = state.sessionId;
      if (!sessionId || (state.phase !== 'recording' && state.phase !== 'paused')) return;
      accumulatedMs = elapsed();
      await recorder?.stop();
      recorder = null;
      stopTick();
      await writes;
      await releaseMic();
      const s = await deps.buffer.updateSession(sessionId, {
        status: 'finished',
        finishedAt: now(),
        elapsedMs: accumulatedMs,
      });
      set({ elapsedMs: accumulatedMs });
      if (s) await completeFinish(s);
    },

    async discard() {
      const sessionId = state.sessionId;
      if (!sessionId) return;
      abort.aborted = true;
      stopKeepalive();
      await recorder?.stop();
      recorder = null;
      stopTick();
      await writes;
      await releaseMic();
      const s = await deps.buffer.getSession(sessionId);
      if (s) await wipeLocal(s, true);
      abort.aborted = false;
      set({ ...initial(isOnline()) });
    },

    async setHidden(hidden) {
      if (hidden && state.phase === 'recording') {
        // Get the audio so far into IndexedDB now, in case the browser discards the tab.
        await recorder?.cut();
        set({ hidden: true, wasHidden: true });
        return;
      }
      set({ hidden });
    },

    setOnline(online) {
      set({ online });
      if (online) wake?.();
    },

    dismissHiddenNotice() {
      set({ wasHidden: false });
    },

    async dispose() {
      disposed = true;
      abort.aborted = true;
      stopKeepalive();
      await recorder?.stop();
      recorder = null;
      stopTick();
      await writes;
      await releaseMic();
      wake?.();
    },
  };
  return controller;
}
