/*
 * Silero VAD in the browser (AGENTS A1.4 browser compute rule, T-020). The model (Silero VAD v5,
 * from @ricky0123/vad-web 0.0.31, sha256 in SILERO_MODEL_SHA256) and the onnxruntime-web 1.31.1
 * wasm are bundled by Vite as hashed same-origin assets: no CDN, works on clinic Wi-Fi blips.
 * Everything here is lazy: the ~15 MB wasm only downloads when a recording starts.
 *
 * Use: a SpeechMonitor taps the mic stream, resamples to 16 kHz (AudioContext sampleRate), runs
 * 512-sample frames through the model and remembers when speech was heard. The recorder asks
 * hadSpeech(start, end) for each 10 s segment and drops silent ones before upload.
 */

export const SILERO_MODEL_SHA256 =
  '2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f';
export const FRAME_SAMPLES = 512;
export const SAMPLE_RATE = 16_000;
export const SPEECH_THRESHOLD = 0.5;
/** Speech within this margin of a segment's edges counts for it (clock skew, word onsets). */
export const EDGE_MARGIN_MS = 400;
const CONTEXT_SAMPLES = 64;

export interface SpeechDetector {
  /** Probability (0..1) that the 512-sample 16 kHz frame contains speech. */
  process(frame: Float32Array): Promise<number>;
  reset(): void;
  release(): Promise<void>;
}

/** Minimal shape of onnxruntime-web we use (so tests can pass the Node build). */
export interface OrtLike {
  Tensor: new (
    type: 'float32' | 'int64',
    data: Float32Array | BigInt64Array,
    dims: number[],
  ) => unknown;
  InferenceSession: {
    create(
      model: ArrayBuffer | Uint8Array,
      opts?: object,
    ): Promise<{
      run(
        feeds: Record<string, unknown>,
      ): Promise<Record<string, { data: ArrayLike<number> } | undefined>>;
      release(): Promise<void>;
    }>;
  };
}

/** Silero v5 wrapper: 512-sample frames plus 64 samples of context, one recurrent state. */
export async function createSileroDetector(
  ort: OrtLike,
  model: ArrayBuffer | Uint8Array,
): Promise<SpeechDetector> {
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  const sr = new ort.Tensor('int64', BigInt64Array.from([BigInt(SAMPLE_RATE)]), [1]);
  const freshState = () => new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
  let state = freshState();
  let context = new Float32Array(CONTEXT_SAMPLES);
  return {
    async process(frame) {
      const input = new Float32Array(CONTEXT_SAMPLES + frame.length);
      input.set(context, 0);
      input.set(frame, CONTEXT_SAMPLES);
      context = frame.slice(-CONTEXT_SAMPLES);
      const out = await session.run({
        input: new ort.Tensor('float32', input, [1, input.length]),
        state,
        sr,
      });
      if (!out.stateN || !out.output) throw new Error('vad: unexpected model output');
      state = out.stateN;
      return Number(out.output.data[0] ?? 0);
    },
    reset() {
      state = freshState();
      context = new Float32Array(CONTEXT_SAMPLES);
    },
    release: () => session.release(),
  };
}

export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Loads onnxruntime-web + the model from same-origin assets and checks the model's sha256. */
export async function loadBrowserDetector(): Promise<SpeechDetector> {
  const [{ default: modelUrl }, { default: wasmUrl }, ort] = await Promise.all([
    import('@ricky0123/vad-web/dist/silero_vad_v5.onnx?url'),
    import('onnxruntime-web/ort-wasm-simd-threaded.wasm?url'),
    import('onnxruntime-web/wasm'),
  ]);
  ort.env.wasm.wasmPaths = { wasm: wasmUrl };
  ort.env.wasm.numThreads = 1; // no cross-origin isolation needed
  ort.env.wasm.proxy = false;
  const res = await fetch(modelUrl);
  if (!res.ok) throw new Error('vad: model download failed');
  const model = await res.arrayBuffer();
  if ((await sha256Hex(model)) !== SILERO_MODEL_SHA256)
    throw new Error('vad: model checksum mismatch');
  return createSileroDetector(ort as unknown as OrtLike, model);
}

/** Remembers when speech was heard, on the monitor's clock. Pure, unit-tested. */
export class SpeechTimeline {
  private readonly spans: { start: number; end: number }[] = [];
  /** Clock time up to which audio has been classified. */
  processedUntil = Number.NEGATIVE_INFINITY;

  record(start: number, end: number, prob: number): void {
    this.processedUntil = Math.max(this.processedUntil, end);
    if (prob < SPEECH_THRESHOLD) return;
    const last = this.spans[this.spans.length - 1];
    if (last && start - last.end <= 50) last.end = Math.max(last.end, end);
    else this.spans.push({ start, end });
  }

  hadSpeech(start: number, end: number, margin = EDGE_MARGIN_MS): boolean {
    return this.spans.some((s) => s.end >= start - margin && s.start <= end + margin);
  }

  /** Forget spans that ended before `t` (keeps memory flat in long consults). */
  prune(t: number): void {
    while (this.spans.length > 0 && (this.spans[0]?.end ?? 0) < t) this.spans.shift();
  }
}

export interface SpeechMonitor {
  /** True if any speech was heard in [start, end]. Waits briefly for the classifier to catch up. */
  hadSpeech(start: number, end: number): Promise<boolean>;
  /** Set when the model failed mid-session: callers then upload everything (untrimmed). */
  readonly failed: boolean;
  stop(): Promise<void>;
}

// AudioWorklet that forwards 512-sample frames (the AudioContext runs at 16 kHz).
const WORKLET_SOURCE = `
class CosVadTap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(${FRAME_SAMPLES}); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === ${FRAME_SAMPLES}) { this.port.postMessage(this.buf.slice()); this.n = 0; }
    }
    return true;
  }
}
registerProcessor('cos-vad-tap', CosVadTap);
`;

/** Taps the stream and classifies it continuously. Throws if audio processing is unavailable. */
export async function startSpeechMonitor(
  stream: MediaStream,
  detector: SpeechDetector,
  now: () => number = () => performance.now(),
): Promise<SpeechMonitor> {
  const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
  const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'text/javascript' }));
  try {
    await ctx.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  const source = ctx.createMediaStreamSource(stream);
  const tap = new AudioWorkletNode(ctx, 'cos-vad-tap');
  const sink = ctx.createGain();
  sink.gain.value = 0;
  source.connect(tap);
  tap.connect(sink);
  sink.connect(ctx.destination);

  const timeline = new SpeechTimeline();
  const frameMs = (FRAME_SAMPLES / SAMPLE_RATE) * 1000;
  let failed = false;
  let queue = Promise.resolve();
  tap.port.onmessage = (ev: MessageEvent<Float32Array>) => {
    const end = now();
    const frame = ev.data;
    queue = queue.then(async () => {
      if (failed) return;
      try {
        timeline.record(end - frameMs, end, await detector.process(frame));
      } catch {
        failed = true;
      }
    });
  };

  return {
    get failed() {
      return failed;
    },
    async hadSpeech(start, end) {
      const deadline = now() + 1_000;
      while (!failed && timeline.processedUntil < end - frameMs * 2 && now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      if (failed) return true;
      const heard = timeline.hadSpeech(start, end);
      timeline.prune(start - 60_000);
      return heard;
    },
    async stop() {
      tap.port.onmessage = null;
      source.disconnect();
      tap.disconnect();
      await ctx.close().catch(() => undefined);
      await queue;
    },
  };
}
