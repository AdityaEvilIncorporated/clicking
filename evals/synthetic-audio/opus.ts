import { spawnSync } from 'node:child_process';
import { OPUS_BITRATE_KBPS, SAMPLE_RATE_HZ } from './types';
import { encodeWav } from './noise';

export interface CommandRunnerResult {
  status: number | null;
  stdout: Uint8Array;
  stderr: string;
  error?: Error;
}

export type BinaryRunner = (
  cmd: string,
  args: readonly string[],
  input: Uint8Array,
) => CommandRunnerResult;

export interface OpusEncodeResult {
  bytes: Uint8Array;
  mimeType: 'audio/webm' | 'audio/ogg';
  encoder: 'ffmpeg' | 'opusenc';
}

const defaultRunner: BinaryRunner = (cmd, args, input) => {
  const res = spawnSync(cmd, [...args], {
    input: Buffer.from(input),
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    status: res.status,
    stdout: new Uint8Array(res.stdout ?? []),
    stderr: res.stderr ? res.stderr.toString('utf8') : '',
    ...(res.error ? { error: res.error } : {}),
  };
};

export function buildFfmpegOpusArgs(sampleRate = SAMPLE_RATE_HZ): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    's16le',
    '-ar',
    String(sampleRate),
    '-ac',
    '1',
    '-i',
    'pipe:0',
    '-c:a',
    'libopus',
    '-b:a',
    `${OPUS_BITRATE_KBPS}k`,
    '-vbr',
    'on',
    '-application',
    'voip',
    '-f',
    'webm',
    'pipe:1',
  ];
}

export function buildOpusencArgs(): string[] {
  return ['--bitrate', String(OPUS_BITRATE_KBPS), '--speech', '--quiet', '-', '-'];
}

/**
 * Encodes 24 kHz mono 16-bit PCM into 24 kbps Opus matching the T-012 recorder
 * (`audio/webm` via ffmpeg libopus, falling back to `audio/ogg` via opusenc).
 */
export function encodeOpus24kbps(
  pcm: Int16Array,
  opts: { sampleRate?: number; runner?: BinaryRunner } = {},
): OpusEncodeResult {
  const sampleRate = opts.sampleRate ?? SAMPLE_RATE_HZ;
  const run = opts.runner ?? defaultRunner;

  const pcmBytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const ff = run('ffmpeg', buildFfmpegOpusArgs(sampleRate), pcmBytes);
  if (!ff.error && ff.status === 0 && ff.stdout.byteLength > 0) {
    return { bytes: ff.stdout, mimeType: 'audio/webm', encoder: 'ffmpeg' };
  }

  const wavBytes = encodeWav(pcm, sampleRate);
  const oe = run('opusenc', buildOpusencArgs(), wavBytes);
  if (!oe.error && oe.status === 0 && oe.stdout.byteLength > 0) {
    return { bytes: oe.stdout, mimeType: 'audio/ogg', encoder: 'opusenc' };
  }

  throw new Error(
    'Opus 24 kbps encoder unavailable: install ffmpeg (with libopus) or opus-tools (opusenc) for live audio generation',
  );
}
