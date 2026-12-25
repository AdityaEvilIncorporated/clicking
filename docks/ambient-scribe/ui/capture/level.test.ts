import { describe, expect, it } from 'vitest';
import { createLevelMeter, levelFromSamples } from './level';

const tone = (amplitude: number) =>
  Float32Array.from({ length: 1024 }, (_, i) => amplitude * Math.sin(i / 5));

describe('microphone level', () => {
  it('is zero for silence and rises with the sound', () => {
    expect(levelFromSamples(new Float32Array(1024))).toBe(0);
    expect(levelFromSamples(new Float32Array(0))).toBe(0);
    const quiet = levelFromSamples(tone(0.02));
    const loud = levelFromSamples(tone(0.3));
    expect(quiet).toBeGreaterThan(0.1);
    expect(loud).toBeGreaterThan(quiet);
    expect(levelFromSamples(tone(1))).toBe(1);
  });

  it('stays flat, without an error, where the browser has no AudioContext', () => {
    const meter = createLevelMeter({} as MediaStream);
    expect(meter.read()).toBe(0);
    expect(() => meter.stop()).not.toThrow();
  });
});
