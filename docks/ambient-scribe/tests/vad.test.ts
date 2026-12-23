import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
  createSileroDetector,
  FRAME_SAMPLES,
  SILERO_MODEL_SHA256,
  sha256Hex,
  SpeechTimeline,
  type OrtLike,
} from '../ui/capture/vad';

const require = createRequire(import.meta.url);

describe('speech timeline (VAD gate)', () => {
  it('keeps a segment with speech anywhere in it (plus edge margin), drops a silent one', () => {
    const t = new SpeechTimeline();
    for (let ms = 0; ms < 30_000; ms += 32) {
      const speech = ms >= 3_000 && ms < 5_000; // speech only in the first segment
      t.record(ms, ms + 32, speech ? 0.9 : 0.05);
    }
    expect(t.hadSpeech(0, 10_000)).toBe(true);
    expect(t.hadSpeech(10_000, 20_000)).toBe(false);
    expect(t.hadSpeech(5_300, 15_000)).toBe(true); // within the 400 ms margin
    expect(t.processedUntil).toBe(30_016);
    t.prune(6_000);
    expect(t.hadSpeech(0, 10_000)).toBe(false);
  });
});

describe('Silero VAD v5 model (pinned, self-hosted)', () => {
  const modelPath = require.resolve('@ricky0123/vad-web/dist/silero_vad_v5.onnx');
  const model = readFileSync(modelPath);

  it('is the pinned file', async () => {
    expect(await sha256Hex(model)).toBe(SILERO_MODEL_SHA256);
  });

  it('runs on onnxruntime-web and calls silence silence', async () => {
    const ort = (await import('onnxruntime-web')) as unknown as OrtLike & {
      env: { wasm: { numThreads: number } };
    };
    ort.env.wasm.numThreads = 1;
    const d = await createSileroDetector(ort, new Uint8Array(model));
    let max = 0;
    for (let i = 0; i < 20; i += 1)
      max = Math.max(max, await d.process(new Float32Array(FRAME_SAMPLES)));
    expect(max).toBeLessThan(0.5);
    d.reset();
    await d.release();
  }, 30_000);
});
