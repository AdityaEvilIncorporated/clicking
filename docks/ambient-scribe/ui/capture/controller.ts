import type { BufferedSession, ChunkBuffer } from './buffer';
import {
  createRotatingRecorder,
  isRecordingSupported,
  type RecorderFactory,
  type RotatingRecorder,
  type Segment,
} from './recorder';
import { isRefusalCode, type RefusalCode, type ScribeTransport } from './transport';
import {
  CUT_OFF_MS,
  FINISH_UPLOAD_WINDOW_MS,
  isCutOff,
  sweepExpiredSessions,
  wipeLocalSession,
} from './expiry';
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
 *    its sweeper keeps the audio; once the browser goes quiet the server wipes it ≤ 5 min later;
 *  - a little before the server would do that (CUT_OFF_MS without contact), the recording stops
 *    here and the buffer is cleared, because the rest could no longer be used (T-141). A shorter
 *    gap sends everything.
 * No audio, transcript or draft content is ever logged.
 */

export { CUT_OFF_MS, FINISH_UPLOAD_WINDOW_MS };
/** Keepalive period while a session is open (matches KEEPALIVE_MS on the server). */
export const KEEPALIVE_MS = 60_000;
/** While the server can't be reached, ask again this often: a short gap must not end a recording. */
export const KEEPALIVE_RETRY_MS = 15_000;
/** How often an open recording checks how long the server has been out of reach. */
export const CONTACT_CHECK_MS = 5_000;

export type FallbackReason =
  | 'mic_denied'
  | 'no_mic'
  | 'unsupported'
  | 'upload_timeout'
  | 'session_closed'
  | 'connection_lost'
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
  /** Recorded time at the last pause or stop. For a running clock use controller.elapsedMs(). */
  elapsedMs: number;
  /** Chunks waiting in the encrypted buffer. */
  pending: number;
  online: boolean;
  /** The server holds part of this recording, so it can only wait CUT_OFF_MS for the rest. */
  partSent: boolean;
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
  contactCheckMs?: number;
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
  partSent: false,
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
  /** Recorded time so far without pauses. The screen reads it; it never redraws the page. */
  elapsedMs(): number;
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
  let alive: ReturnType<typeof setInterval> | null = null;
  let watch: ReturnType<typeof setInterval> | null = null;
  /** Last request the server confirmed, by the time it was sent. */
  let contact: { sessionId: string; at: number } | null = null;
  /** Send time of the last keepalive, and whether it got through. */
  let lastPing = { at: 0, failed: false };
  let pinging = false;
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
    onContact: (sessionId: string, sentAt: number) => reached(sessionId, sentAt),
  };

  const elapsed = () => accumulatedMs + (recorder?.active ? clock() - segmentStartedAt : 0);

  const reached = (sessionId: string, sentAt: number) => {
    if (sessionId !== state.sessionId) return;
    if (contact?.sessionId !== sessionId || contact.at < sentAt)
      contact = { sessionId, at: sentAt };
    if (!state.partSent) set({ partSent: true });
  };
  const contactAt = (sessionId: string) =>
    contact?.sessionId === sessionId ? contact.at : undefined;

  const isOpen = (sessionId: string) =>
    state.sessionId === sessionId && (state.phase === 'recording' || state.phase === 'paused');

  /** Tells the server the session is open; a 'closed' answer means it already wiped it. */
  const ping = async (sessionId: string) => {
    if (pinging || !isOpen(sessionId)) return;
    pinging = true;
    const sentAt = now();
    const r = await deps.transport
      .keepalive(deps.encounterId, sessionId)
      .catch(() => 'later' as const);
    pinging = false;
    lastPing = { at: sentAt, failed: r === 'later' };
    if (r === 'ok') {
      reached(sessionId, sentAt);
      wake?.(); // Pieces waiting for another try can go now.
      await deps.buffer
        .updateSession(sessionId, { lastActivityAt: now(), lastContactAt: sentAt })
        .catch(() => null);
    } else if (r !== 'later' && state.sessionId === sessionId)
      await closeRejected(sessionId, closedReason(r));
  };

  const startKeepalive = (sessionId: string) => {
    if (alive) return;
    lastPing = { at: now(), failed: false };
    alive = setInterval(() => void ping(sessionId), deps.keepaliveMs ?? KEEPALIVE_MS);
    startWatch(sessionId);
  };
  const stopKeepalive = () => {
    if (alive) clearInterval(alive);
    alive = null;
  };

  /** Ends the recording once the server has been out of reach for too long. */
  const startWatch = (sessionId: string) => {
    if (watch) return;
    watch = setInterval(() => {
      if (!isOpen(sessionId) && !(state.sessionId === sessionId && state.phase === 'uploading'))
        return;
      const at = contactAt(sessionId);
      if (at === undefined) return; // The server holds nothing, so there is nothing to lose.
      if (isCutOff(at, now())) void cutOff(sessionId).catch(() => undefined);
      else if (lastPing.failed && now() - lastPing.at >= KEEPALIVE_RETRY_MS) void ping(sessionId);
    }, deps.contactCheckMs ?? CONTACT_CHECK_MS);
  };
  const stopWatch = () => {
    if (watch) clearInterval(watch);
    watch = null;
  };

  const releaseMic = async () => {
    await monitor?.stop().catch(() => undefined);
    monitor = null;
    for (const t of stream?.getTracks() ?? []) t.stop();
    stream = null;
  };

  const closeMic = async () => {
    await recorder?.stop();
    recorder = null;
    await releaseMic();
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

  const closeRejected = async (
    sessionId: string,
    fallback: FallbackReason,
    keepTombstone = false,
  ) => {
    if (rejectedId === sessionId) return; // The first reason stays on the screen.
    rejectedId = sessionId;
    stopKeepalive();
    stopWatch();
    await closeMic();
    await writes; // The last piece must not land in the buffer after it is cleared.
    await deps.buffer.clearSession(sessionId, { keepTombstone, now: now() });
    set({ phase: 'fallback', fallback, pending: 0 });
    wake?.(); // A background upload that waits for another try sees that the session is gone.
  };

  const cutOff = async (sessionId: string) => {
    if (rejectedId === sessionId) return;
    await closeRejected(sessionId, 'connection_lost', true);
    // The tombstone holds no audio; it goes once the server confirms, now or on a later load.
    const s = await deps.buffer.getSession(sessionId);
    if (s) await wipeLocal(s, true);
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
    startWatch(session.sessionId);
    bgAbort.aborted = true;
    wake?.();
    await draining;
    if (rejectedId === session.sessionId) return;
    bgAbort = { aborted: false };
    const drained = await drainSession(uploaderDeps, session.sessionId, { until, signal: abort });
    if (abort.aborted || rejectedId === session.sessionId) return;
    stopWatch();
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
    elapsedMs: elapsed,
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
        const waiting =
          s.status === 'recording' || (await deps.buffer.pendingSeqs(s.sessionId)).length > 0;
        if (waiting && isCutOff(s.lastContactAt, now())) {
          await cutOff(s.sessionId);
          return;
        }
        if (s.lastContactAt !== undefined)
          contact = { sessionId: s.sessionId, at: s.lastContactAt };
        set({ sessionId: s.sessionId, partSent: contact !== null });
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
        if (rejectedId === state.sessionId) {
          // Cut off while the browser asked for the microphone.
          await closeMic();
          return;
        }
      } else {
        segmentStartedAt = clock();
        recorder.resume();
      }
      set({ phase: 'recording' });
    },

    async finish() {
      const sessionId = state.sessionId;
      if (!sessionId || (state.phase !== 'recording' && state.phase !== 'paused')) return;
      accumulatedMs = elapsed();
      await recorder?.stop();
      recorder = null;
      await writes;
      await releaseMic();
      if (rejectedId === sessionId) return;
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
      stopWatch();
      await recorder?.stop();
      recorder = null;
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
      if (!online) return;
      wake?.();
      if (state.sessionId) void ping(state.sessionId);
    },

    dismissHiddenNotice() {
      set({ wasHidden: false });
    },

    async dispose() {
      disposed = true;
      abort.aborted = true;
      stopKeepalive();
      stopWatch();
      await recorder?.stop();
      recorder = null;
      await writes;
      await releaseMic();
      wake?.();
    },
  };
  return controller;
}
