/** How loud the microphone is right now, 0 to 1, for the bars on the screen. */
export interface LevelMeter {
  read(): number;
  stop(): void;
}

/** Quiet speech should already move the bars, so the scale is not linear. */
export function levelFromSamples(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.min(1, Math.sqrt(Math.sqrt(sum / samples.length)) * 1.6);
}

/**
 * Listens beside the recorder; it never touches the audio that is saved. If the browser refuses
 * an AudioContext the bars stay flat and the recording goes on.
 */
export function createLevelMeter(stream: MediaStream): LevelMeter {
  try {
    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    void ctx.resume().catch(() => undefined);
    const samples = new Float32Array(analyser.fftSize);
    return {
      read() {
        analyser.getFloatTimeDomainData(samples);
        return levelFromSamples(samples);
      },
      stop() {
        source.disconnect();
        void ctx.close().catch(() => undefined);
      },
    };
  } catch {
    return { read: () => 0, stop: () => undefined };
  }
}
