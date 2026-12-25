import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { loadCases } from '../../src/load';
import { generateSyntheticAudioSet } from '../generator';
import {
  decodePcm16,
  encodeWav,
  generateClinicNoise,
  measureSnrDb,
  mixSpeechWithNoise,
} from '../noise';
import { buildFfmpegOpusArgs, encodeOpus24kbps, type BinaryRunner } from '../opus';
import { GeminiSyntheticTtsClient } from '../tts';
import {
  DEFAULT_SPEAKER_VOICES,
  OPUS_BITRATE_KBPS,
  SAMPLE_RATE_HZ,
  SNR_DB_BY_LEVEL,
  SyntheticAudioManifestSchema,
  type NoiseType,
  type SnrLevel,
} from '../types';

const EVALS_DIR = fileURLToPath(new URL('../..', import.meta.url));
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'clinic-os-t030-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeSineSpeechPcm(seconds = 1.0, freqHz = 440): Int16Array {
  const n = Math.round(SAMPLE_RATE_HZ * seconds);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i += 1) {
    out[i] = Math.round(12_000 * Math.sin((2 * Math.PI * freqHz * i) / SAMPLE_RATE_HZ));
  }
  return out;
}

describe('T-030 clinic noise synthesis and 3-level SNR mixer', () => {
  it('synthesizes deterministic fan, traffic, and chatter noise and calibrates 20/12/5 dB SNR', () => {
    const speech = makeSineSpeechPcm(2.0);
    const noiseTypes: NoiseType[] = ['fan', 'traffic', 'chatter'];
    const snrLevels: SnrLevel[] = ['high', 'medium', 'low'];

    for (const noiseType of noiseTypes) {
      const a = generateClinicNoise(noiseType, speech.length, 'c001');
      const b = generateClinicNoise(noiseType, speech.length, 'c001');
      expect(a).toEqual(b);
      expect(a.length).toBe(speech.length);

      for (const level of snrLevels) {
        const targetDb = SNR_DB_BY_LEVEL[level];
        const mixed = mixSpeechWithNoise(speech, a, targetDb);
        const measured = measureSnrDb(speech, mixed);
        expect(measured).toBeGreaterThan(targetDb - 1.0);
        expect(measured).toBeLessThan(targetDb + 1.0);
      }
    }
  });

  it('round-trips 24 kHz mono PCM through WAV encode/decode', () => {
    const speech = makeSineSpeechPcm(0.2);
    const wav = encodeWav(speech);
    expect(String.fromCharCode(wav[0] ?? 0, wav[1] ?? 0, wav[2] ?? 0, wav[3] ?? 0)).toBe('RIFF');
    expect(decodePcm16(wav)).toEqual(speech);
  });
});

describe('T-030 Opus 24 kbps encoder', () => {
  it('invokes ffmpeg libopus at 24 kbps matching T-012 recorder and falls back to opusenc', () => {
    const speech = makeSineSpeechPcm(0.1);
    const calls: string[] = [];
    const ffmpegOk: BinaryRunner = (cmd, args) => {
      calls.push(`${cmd}:${args.join(' ')}`);
      return { status: 0, stdout: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]), stderr: '' };
    };
    const res1 = encodeOpus24kbps(speech, { runner: ffmpegOk });
    expect(res1.encoder).toBe('ffmpeg');
    expect(res1.mimeType).toBe('audio/webm');
    expect(buildFfmpegOpusArgs()).toContain(`${OPUS_BITRATE_KBPS}k`);

    const opusencFallback: BinaryRunner = (cmd) => {
      if (cmd === 'ffmpeg') {
        return { status: null, stdout: new Uint8Array(0), stderr: '', error: new Error('ENOENT') };
      }
      return { status: 0, stdout: new Uint8Array([0x4f, 0x67, 0x67, 0x53]), stderr: '' };
    };
    const res2 = encodeOpus24kbps(speech, { runner: opusencFallback });
    expect(res2.encoder).toBe('opusenc');
    expect(res2.mimeType).toBe('audio/ogg');
  });
});

describe('T-030 TTS client and T-019 residency/egress guard', () => {
  it('refuses vertex_mumbai and mock modes, never places keys in URLs, and uses male+female voices', async () => {
    expect(
      () =>
        new GeminiSyntheticTtsClient({
          env: {
            AI_MODE: 'vertex_mumbai',
            GEMINI_DEV_SYNTHETIC_API_KEY: 'fake-key',
          },
        }),
    ).toThrow();

    expect(
      () =>
        new GeminiSyntheticTtsClient({
          env: { AI_MODE: 'mock' },
        }),
    ).toThrow(/AI_MODE=dev_synthetic/);

    expect(DEFAULT_SPEAKER_VOICES.doctor.gender).toBe('male');
    expect(DEFAULT_SPEAKER_VOICES.patient.gender).toBe('female');
    expect(DEFAULT_SPEAKER_VOICES.doctor.voiceName).not.toBe(
      DEFAULT_SPEAKER_VOICES.patient.voiceName,
    );

    const pcmBytes = encodeWav(makeSineSpeechPcm(0.25));
    const b64 = Buffer.from(pcmBytes).toString('base64');
    const seenUrls: string[] = [];
    const seenHeaders: Array<RequestInit['headers']> = [];
    const seenBodies: string[] = [];
    const sleeps: number[] = [];
    let attempt = 0;

    const client = new GeminiSyntheticTtsClient({
      env: {
        AI_MODE: 'dev_synthetic',
        GEMINI_DEV_SYNTHETIC_API_KEY: 'synthetic-secret-key',
      },
      rpm: 600,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      fetch: (input, init) => {
        seenUrls.push(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        );
        seenHeaders.push(init?.headers);
        seenBodies.push(String(init?.body ?? ''));
        attempt += 1;
        if (attempt === 1) {
          return Promise.resolve(
            new Response('rate limited', { status: 429, headers: { 'retry-after': '2' } }),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [{ inlineData: { mimeType: 'audio/wav', data: b64 } }],
                  },
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      },
    });

    const out = await client.synthesizeConsult('c001', [
      { speaker: 'doctor', text: 'Haan bataiye, kya takleef hai?' },
      { speaker: 'patient', text: 'Teen din se bukhar hai.' },
    ]);

    expect(out.pcm.length).toBeGreaterThan(0);
    expect(sleeps).toContain(2000);
    expect(seenUrls[0]).toContain('generativelanguage.googleapis.com');
    expect(seenUrls[0]).not.toContain('synthetic-secret-key');
    expect(JSON.stringify(seenHeaders[0])).toContain('synthetic-secret-key');
    expect(seenBodies[1]).toContain(DEFAULT_SPEAKER_VOICES.doctor.voiceName);
    expect(seenBodies[1]).toContain(DEFAULT_SPEAKER_VOICES.patient.voiceName);
  });
});

describe('T-030 offline mock manifest & resumable live pipeline (zero PII logged)', () => {
  it('writes complete >=50-case manifest offline in AI_MODE=mock with ₹0 cost and all 3 noise/SNR levels', async () => {
    const tmp = makeTempDir();
    const manifestPath = join(tmp, 'manifest.json');
    const logs: string[] = [];

    const res = await generateSyntheticAudioSet({
      env: { AI_MODE: 'mock' },
      evalsDir: EVALS_DIR,
      audioDir: join(tmp, 'audio'),
      manifestPath,
      nowIso: '2026-12-20T10:15:00.000Z',
      log: (line) => logs.push(line),
    });

    expect(res.manifest.caseCount).toBeGreaterThanOrEqual(50);
    expect(res.skippedMock).toBe(res.manifest.caseCount);
    expect(res.synthesizedNow).toBe(0);
    expect(res.manifest.aiMode).toBe('mock');

    const noiseSet = new Set(res.manifest.entries.map((e) => e.noiseType));
    const snrSet = new Set(res.manifest.entries.map((e) => e.snrLevel));
    expect(noiseSet).toEqual(new Set(['fan', 'traffic', 'chatter']));
    expect(snrSet).toEqual(new Set(['high', 'medium', 'low']));

    const written = JSON.parse(readFileSync(manifestPath, 'utf8')) as { caseCount: number };
    expect(written.caseCount).toBe(res.manifest.caseCount);
  });

  it('resumes cleanly after rate-limit pause and never logs transcript text or API key', async () => {
    const tmp = makeTempDir();
    const audioDir = join(tmp, 'audio');
    const manifestPath = join(tmp, 'manifest.json');
    const subset = loadCases().slice(0, 3);
    const logs: string[] = [];

    const pcmBytes = encodeWav(makeSineSpeechPcm(0.2));
    const b64 = Buffer.from(pcmBytes).toString('base64');
    let callCount = 0;

    const fakeOpus: BinaryRunner = () => ({
      status: 0,
      stdout: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02]),
      stderr: '',
    });

    const firstRun = await generateSyntheticAudioSet({
      env: {
        AI_MODE: 'dev_synthetic',
        GEMINI_DEV_SYNTHETIC_API_KEY: 'secret-api-key-never-log',
      },
      evalsDir: EVALS_DIR,
      audioDir,
      manifestPath,
      cases: subset,
      rpm: 6000,
      sleep: () => Promise.resolve(),
      opusRunner: fakeOpus,
      log: (line) => logs.push(line),
      fetch: () => {
        callCount += 1;
        // Succeed on case 1, exhaust quota (429) on case 2
        if (callCount >= 2) {
          return Promise.resolve(new Response('quota', { status: 429 }));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              candidates: [
                { content: { parts: [{ inlineData: { mimeType: 'audio/wav', data: b64 } }] } },
              ],
            }),
            { status: 200 },
          ),
        );
      },
    });

    expect(firstRun.synthesizedNow).toBe(1);
    expect(firstRun.rateLimitStopped).toBe(true);
    expect(existsSync(join(audioDir, 'clips', 'c001.webm'))).toBe(true);
    expect(existsSync(join(audioDir, 'clips', 'c001.json'))).toBe(true);

    let secondRunCalls = 0;
    const secondRun = await generateSyntheticAudioSet({
      env: {
        AI_MODE: 'dev_synthetic',
        GEMINI_DEV_SYNTHETIC_API_KEY: 'secret-api-key-never-log',
      },
      evalsDir: EVALS_DIR,
      audioDir,
      manifestPath,
      cases: subset,
      rpm: 6000,
      sleep: () => Promise.resolve(),
      opusRunner: fakeOpus,
      log: (line) => logs.push(line),
      fetch: () => {
        secondRunCalls += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              candidates: [
                { content: { parts: [{ inlineData: { mimeType: 'audio/wav', data: b64 } }] } },
              ],
            }),
            { status: 200 },
          ),
        );
      },
    });

    expect(secondRun.resumedExisting).toBe(1);
    expect(secondRun.synthesizedNow).toBe(2);
    expect(secondRun.rateLimitStopped).toBe(false);
    expect(secondRunCalls).toBe(2);

    const allLogs = logs.join('\n');
    expect(allLogs).not.toContain('secret-api-key-never-log');
    expect(allLogs).not.toContain('bukhar');
    expect(allLogs).not.toContain('Dolo 650');

    // Verify gitignore blocks audio files in evals/audio/
    const gitignorePath = join(EVALS_DIR, 'audio', '.gitignore');
    writeFileSync(join(audioDir, 'clips', 'check.txt'), 'ok');
    expect(readFileSync(gitignorePath, 'utf8')).toContain('*');
  });

  it('commits a valid 56-case offline manifest at evals/synthetic-audio/manifest.json', () => {
    const manifestPath = join(EVALS_DIR, 'synthetic-audio', 'manifest.json');
    const parsed = SyntheticAudioManifestSchema.parse(
      JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown,
    );
    expect(parsed.caseCount).toBe(56);
    expect(parsed.aiMode).toBe('mock');
    expect(parsed.synthesizedCount).toBe(0);
    expect(
      parsed.entries.every((e) => e.ttsStatus === 'skipped_mock' && e.audioSha256 === null),
    ).toBe(true);
    expect(new Set(parsed.entries.map((e) => e.noiseType))).toEqual(
      new Set(['fan', 'traffic', 'chatter']),
    );
    expect(new Set(parsed.entries.map((e) => e.snrLevel))).toEqual(
      new Set(['high', 'medium', 'low']),
    );
  });
});
