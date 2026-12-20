import { SAMPLE_RATE_HZ, type NoiseType } from './types';

/*
 * Self-generated procedural clinic noise (fan, traffic, chatter) and RMS-calibrated SNR mixer.
 * Zero third-party audio samples: 100% repo-owned DSP synthesis (CC0/MIT equivalent, T-030).
 */

/** Deterministic xorshift32 PRNG returning floats in [-1, 1]. */
function createPrng(seed: number): () => number {
  let state = seed >>> 0 || 0x12345678;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) / 0x80000000) - 1;
  };
}

export function hashSeed(label: string): number {
  let h = 2166136261;
  for (let i = 0; i < label.length; i += 1) {
    h ^= label.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function normaliseToUnitRms(samples: Float32Array): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i] ?? 0;
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, samples.length));
  if (rms < 1e-8) return samples;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    out[i] = (samples[i] ?? 0) / rms;
  }
  return out;
}

/**
 * Generates synthetic clinic background noise at 24 kHz mono, normalised to unit RMS:
 * - `fan`: ceiling-fan blade-pass AM (~21 Hz) + 100/200 Hz motor hum + brown air turbulence
 * - `traffic`: low-pass urban street rumble + intermittent distant horn pulses + vehicle swells
 * - `chatter`: waiting-room multi-talker speech-band (300–3400 Hz) syllabic-envelope babble
 */
export function generateClinicNoise(
  type: NoiseType,
  sampleCount: number,
  seedLabel: string = type,
  sampleRate = SAMPLE_RATE_HZ,
): Float32Array {
  const rand = createPrng(hashSeed(`${type}:${seedLabel}`));
  const out = new Float32Array(sampleCount);

  if (type === 'fan') {
    let brown = 0;
    for (let i = 0; i < sampleCount; i += 1) {
      const t = i / sampleRate;
      brown = 0.96 * brown + 0.08 * rand();
      const bladeAm = 0.72 + 0.28 * Math.sin(2 * Math.PI * 21.5 * t);
      const hum = 0.14 * Math.sin(2 * Math.PI * 100 * t) + 0.06 * Math.sin(2 * Math.PI * 200 * t);
      out[i] = brown * bladeAm + hum;
    }
    return normaliseToUnitRms(out);
  }

  if (type === 'traffic') {
    let rumble = 0;
    let prev = 0;
    for (let i = 0; i < sampleCount; i += 1) {
      const t = i / sampleRate;
      rumble = 0.985 * rumble + 0.05 * rand();
      const hp = rumble - 0.92 * prev;
      prev = rumble;
      const swell = 0.65 + 0.35 * Math.sin(2 * Math.PI * 0.17 * t + 0.8);
      // Periodic distant vehicle horn pulses (~every 4.2 s, 180 ms dual-tone burst)
      const phase = t % 4.2;
      const hornEnv =
        phase > 1.4 && phase < 1.58 ? Math.sin((Math.PI * (phase - 1.4)) / 0.18) : 0;
      const horn =
        hornEnv *
        0.18 *
        (Math.sin(2 * Math.PI * 415 * t) + 0.8 * Math.sin(2 * Math.PI * 523 * t));
      out[i] = (rumble * 0.8 + hp * 0.4) * swell + horn;
    }
    return normaliseToUnitRms(out);
  }

  // `chatter`: 4 overlapping modulated speech-band babble streams (no intelligible words)
  const lpStates = [0, 0, 0, 0];
  const hpStates = [0, 0, 0, 0];
  const modFreqs = [3.4, 4.3, 5.1, 2.9];
  const carrierFreqs = [420, 610, 790, 960];
  for (let i = 0; i < sampleCount; i += 1) {
    const t = i / sampleRate;
    let sum = 0;
    for (let v = 0; v < 4; v += 1) {
      const raw = rand();
      const lp = 0.78 * (lpStates[v] ?? 0) + 0.22 * raw;
      const hp = lp - 0.95 * (hpStates[v] ?? 0);
      lpStates[v] = lp;
      hpStates[v] = lp;
      const mf = modFreqs[v] ?? 4;
      const cf = carrierFreqs[v] ?? 500;
      const env = Math.max(0, 0.5 + 0.5 * Math.sin(2 * Math.PI * mf * t + v * 1.3));
      const formant = 0.65 + 0.35 * Math.sin(2 * Math.PI * cf * t);
      sum += hp * env * formant;
    }
    out[i] = sum;
  }
  return normaliseToUnitRms(out);
}

/**
 * Computes RMS of active speech samples (above a -45 dBFS gate relative to peak) so
 * inter-turn pauses do not skew the SNR calibration.
 */
export function activeSpeechRms(pcm: Int16Array): number {
  let peak = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    const abs = Math.abs(pcm[i] ?? 0);
    if (abs > peak) peak = abs;
  }
  if (peak === 0) return 0;
  const gate = peak * 0.01;
  let sumSq = 0;
  let count = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    const v = (pcm[i] ?? 0) / 32768;
    if (Math.abs(pcm[i] ?? 0) >= gate) {
      sumSq += v * v;
      count += 1;
    }
  }
  return Math.sqrt(sumSq / Math.max(1, count));
}

export function rmsFloat(samples: Float32Array): number {
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i] ?? 0;
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / Math.max(1, samples.length));
}

/**
 * Mixes 16-bit speech PCM with unit-RMS clinic noise at the requested SNR (in dB),
 * applying a gentle tanh soft limiter only near full scale to prevent hard clipping.
 */
export function mixSpeechWithNoise(
  speech: Int16Array,
  noise: Float32Array,
  snrDb: number,
): Int16Array {
  if (noise.length < speech.length) {
    throw new Error(`noise buffer (${noise.length}) shorter than speech (${speech.length})`);
  }
  const speechRms = activeSpeechRms(speech);
  const noiseRms = rmsFloat(noise.subarray(0, speech.length));
  const noiseGain =
    speechRms > 0 && noiseRms > 1e-8 ? speechRms / (noiseRms * Math.pow(10, snrDb / 20)) : 0;

  const out = new Int16Array(speech.length);
  for (let i = 0; i < speech.length; i += 1) {
    const s = (speech[i] ?? 0) / 32768;
    const n = (noise[i] ?? 0) * noiseGain;
    let mixed = s + n;
    if (Math.abs(mixed) > 0.92) {
      mixed = Math.tanh(mixed);
    }
    const clamped = Math.max(-1, Math.min(1, mixed));
    out[i] = Math.round(clamped * 32767);
  }
  return out;
}

/** Measures empirical SNR in dB between clean speech and added noise component. */
export function measureSnrDb(speech: Int16Array, mixed: Int16Array): number {
  const sRms = activeSpeechRms(speech);
  const diff = new Float32Array(speech.length);
  for (let i = 0; i < speech.length; i += 1) {
    diff[i] = ((mixed[i] ?? 0) - (speech[i] ?? 0)) / 32768;
  }
  const nRms = rmsFloat(diff);
  if (sRms <= 0 || nRms <= 1e-10) return Infinity;
  return 20 * Math.log10(sRms / nRms);
}

/** Encodes mono 16-bit PCM into a standard RIFF WAV container. */
export function encodeWav(pcm: Int16Array, sampleRate = SAMPLE_RATE_HZ): Uint8Array {
  const dataBytes = pcm.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeStr = (offset: number, str: string): void => {
    for (let i = 0; i < str.length; i += 1) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < pcm.length; i += 1) {
    view.setInt16(44 + i * 2, pcm[i] ?? 0, true);
  }
  return new Uint8Array(buf);
}

/** Decodes raw L16 PCM or WAV bytes into mono Int16Array. */
export function decodePcm16(bytes: Uint8Array): Int16Array {
  if (
    bytes.byteLength >= 44 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 12;
    while (offset + 8 <= bytes.byteLength) {
      const id = String.fromCharCode(
        bytes[offset] ?? 0,
        bytes[offset + 1] ?? 0,
        bytes[offset + 2] ?? 0,
        bytes[offset + 3] ?? 0,
      );
      const size = view.getUint32(offset + 4, true);
      if (id === 'data') {
        const dataOffset = offset + 8;
        const count = Math.floor(Math.min(size, bytes.byteLength - dataOffset) / 2);
        const out = new Int16Array(count);
        for (let i = 0; i < count; i += 1) {
          out[i] = view.getInt16(dataOffset + i * 2, true);
        }
        return out;
      }
      offset += 8 + size + (size % 2);
    }
  }
  const count = Math.floor(bytes.byteLength / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Int16Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = view.getInt16(i * 2, true);
  }
  return out;
}

export function concatPcm16WithGaps(
  segments: readonly Int16Array[],
  gapMs = 280,
  sampleRate = SAMPLE_RATE_HZ,
): Int16Array {
  const gapSamples = Math.round((gapMs / 1000) * sampleRate);
  const totalSamples =
    segments.reduce((n, seg) => n + seg.length, 0) + Math.max(0, segments.length - 1) * gapSamples;
  const out = new Int16Array(totalSamples);
  let cursor = 0;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i] ?? new Int16Array(0);
    out.set(seg, cursor);
    cursor += seg.length;
    if (i < segments.length - 1) {
      cursor += gapSamples;
    }
  }
  return out;
}
