import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseAiEnv, type AiEnv, type FetchLike } from '@clinic-os/station/ai';
import { AudioClipCaseSchema } from '../bakeoff/types';
import { loadCases } from '../src/load';
import type { GoldCase } from '../src/types';
import { generateClinicNoise, mixSpeechWithNoise } from './noise';
import { encodeOpus24kbps, type BinaryRunner } from './opus';
import {
  DEFAULT_TTS_MODEL,
  GeminiSyntheticTtsClient,
  RateLimitExhaustedError,
  voicesForTranscript,
} from './tts';
import {
  OPUS_BITRATE_KBPS,
  SAMPLE_RATE_HZ,
  SNR_DB_BY_LEVEL,
  SyntheticAudioManifestSchema,
  type NoiseType,
  type SnrLevel,
  type SyntheticAudioManifest,
  type SyntheticAudioManifestEntry,
} from './types';

const NOISE_TYPES: readonly NoiseType[] = ['fan', 'traffic', 'chatter'];
const SNR_LEVELS: readonly SnrLevel[] = ['high', 'medium', 'low'];

export const NOISE_SOURCE_DOC =
  'Self-generated deterministic 24 kHz DSP synthesis (fan/traffic/chatter, repo-owned CC0/MIT, zero third-party audio)';

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function assignNoiseAndSnr(
  index: number,
  gc: GoldCase,
): { noiseType: NoiseType; snrLevel: SnrLevel; snrDb: number } {
  const noiseType = NOISE_TYPES[index % NOISE_TYPES.length] ?? 'fan';
  let snrLevel = SNR_LEVELS[Math.floor(index / NOISE_TYPES.length) % SNR_LEVELS.length] ?? 'medium';
  if (gc.tags.includes('noisy-audio')) {
    snrLevel = 'low';
  }
  return { noiseType, snrLevel, snrDb: SNR_DB_BY_LEVEL[snrLevel] };
}

export function computeScriptSha256(
  gc: GoldCase,
  noiseType: NoiseType,
  snrLevel: SnrLevel,
  voices: ReturnType<typeof voicesForTranscript>,
): string {
  return sha256Hex(
    JSON.stringify({
      id: gc.id,
      transcript: gc.transcript,
      expected: gc.expected,
      voices,
      noiseType,
      snrLevel,
      snrDb: SNR_DB_BY_LEVEL[snrLevel],
      codec: 'opus',
      bitrateKbps: OPUS_BITRATE_KBPS,
    }),
  );
}

export interface GenerateOptions {
  env: AiEnv;
  evalsDir: string;
  audioDir?: string;
  manifestPath?: string;
  cases?: readonly GoldCase[];
  caseIds?: readonly string[];
  limit?: number;
  force?: boolean;
  rpm?: number;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  opusRunner?: BinaryRunner;
  nowIso?: string;
  log?: (line: string) => void;
}

export interface GenerateResult {
  manifest: SyntheticAudioManifest;
  synthesizedNow: number;
  resumedExisting: number;
  skippedMock: number;
  rateLimitStopped: boolean;
}

function readExistingManifest(manifestPath: string): SyntheticAudioManifest | null {
  if (!existsSync(manifestPath)) return null;
  try {
    const parsed = SyntheticAudioManifestSchema.safeParse(
      JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown,
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  renameSync(tmp, filePath);
}

function canResumeEntry(
  prev: SyntheticAudioManifestEntry | undefined,
  scriptSha256: string,
  clipsDir: string,
  caseId: string,
): prev is SyntheticAudioManifestEntry {
  if (!prev || prev.ttsStatus !== 'synthesized' || !prev.audioSha256) return false;
  if (prev.scriptSha256 !== scriptSha256) return false;
  const ext = prev.mimeType === 'audio/ogg' ? 'ogg' : 'webm';
  const audioPath = join(clipsDir, `${caseId}.${ext}`);
  const clipMetaPath = join(clipsDir, `${caseId}.json`);
  if (!existsSync(audioPath) || !existsSync(clipMetaPath)) return false;
  const actualSha = sha256Hex(readFileSync(audioPath));
  return actualSha === prev.audioSha256;
}

/**
 * Generates the T-030 synthetic Hinglish consult audio set and deterministic manifest:
 * - `AI_MODE=mock` (offline / CI): writes the manifest and skips TTS (₹0 cost).
 * - `AI_MODE=dev_synthetic`: resumable, rate-limit-aware Gemini TTS + clinic noise mixing
 *   at 3 SNR levels + 24 kbps Opus encoding into gitignored `evals/audio/clips/`.
 * - `AI_MODE=vertex_mumbai`: refused by T-019 mode & residency guard.
 */
export async function generateSyntheticAudioSet(opts: GenerateOptions): Promise<GenerateResult> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const parsed = parseAiEnv(opts.env);
  if (parsed.mode === 'vertex_mumbai') {
    throw new Error(
      'synthetic-audio must not run under AI_MODE=vertex_mumbai (use mock or dev_synthetic)',
    );
  }
  const aiMode = parsed.mode;

  const audioDir = opts.audioDir ?? join(opts.evalsDir, 'audio');
  const clipsDir = join(audioDir, 'clips');
  const manifestPath = opts.manifestPath ?? join(opts.evalsDir, 'synthetic-audio', 'manifest.json');
  const casesDir = join(opts.evalsDir, 'cases');

  const allCases = opts.cases ?? loadCases(casesDir);
  const filterSet = opts.caseIds && opts.caseIds.length > 0 ? new Set(opts.caseIds) : null;
  const existingManifest = readExistingManifest(manifestPath);
  const prevById = new Map((existingManifest?.entries ?? []).map((e) => [e.caseId, e]));

  const ttsModel = (opts.env.GEMINI_TTS_MODEL_ID ?? '').trim() || DEFAULT_TTS_MODEL;
  const ttsClient =
    parsed.mode === 'dev_synthetic'
      ? new GeminiSyntheticTtsClient({
          env: opts.env,
          ...(opts.fetch ? { fetch: opts.fetch } : {}),
          ...(opts.sleep ? { sleep: opts.sleep } : {}),
          ...(opts.rpm !== undefined ? { rpm: opts.rpm } : {}),
          model: ttsModel,
        })
      : null;

  if (parsed.mode === 'dev_synthetic') {
    mkdirSync(clipsDir, { recursive: true });
  }

  const entries: SyntheticAudioManifestEntry[] = [];
  let synthesizedNow = 0;
  let resumedExisting = 0;
  let skippedMock = 0;
  let processedLiveCount = 0;
  let rateLimitStopped = false;

  const buildManifest = (): SyntheticAudioManifest => ({
    version: 1,
    synthetic: true,
    generatedAt: opts.nowIso ?? new Date().toISOString(),
    aiMode,
    ttsModel,
    sampleRateHz: SAMPLE_RATE_HZ,
    codec: 'opus',
    bitrateKbps: OPUS_BITRATE_KBPS,
    noiseSource: NOISE_SOURCE_DOC,
    caseCount: entries.length,
    synthesizedCount: entries.filter((e) => e.ttsStatus === 'synthesized').length,
    entries,
  });

  for (let i = 0; i < allCases.length; i += 1) {
    const gc = allCases[i];
    if (!gc) continue;

    const { noiseType, snrLevel, snrDb } = assignNoiseAndSnr(i, gc);
    const voices = voicesForTranscript(gc.transcript);
    const speakers = [...new Set(gc.transcript.map((t) => t.speaker))];
    const scriptSha256 = computeScriptSha256(gc, noiseType, snrLevel, voices);
    const expectedRel = relative(
      join(opts.evalsDir, 'synthetic-audio'),
      join(casesDir, `${gc.id}.json`),
    );
    const prev = prevById.get(gc.id);

    const baseEntry: SyntheticAudioManifestEntry = {
      caseId: gc.id,
      title: gc.title,
      specialty: gc.specialty,
      tags: gc.tags,
      turnCount: gc.transcript.length,
      speakers,
      voices,
      noiseType,
      snrLevel,
      snrDb,
      codec: 'opus',
      bitrateKbps: OPUS_BITRATE_KBPS,
      mimeType: prev?.mimeType ?? 'audio/webm',
      audioFile: `../audio/clips/${gc.id}.${prev?.mimeType === 'audio/ogg' ? 'ogg' : 'webm'}`,
      expectedFile: expectedRel,
      scriptSha256,
      audioSha256: null,
      audioBytes: null,
      durationSeconds: null,
      ttsStatus: 'skipped_mock',
    };

    const selected = filterSet === null || filterSet.has(gc.id);
    if (parsed.mode === 'mock' || !selected) {
      if (parsed.mode === 'mock') skippedMock += 1;
      entries.push(baseEntry);
      continue;
    }

    if (!opts.force && canResumeEntry(prev, scriptSha256, clipsDir, gc.id)) {
      resumedExisting += 1;
      entries.push(prev);
      log(`synthetic-audio: ${gc.id} resumed (${noiseType}/${snrLevel} ${snrDb}dB)`);
      continue;
    }

    if (rateLimitStopped || (opts.limit !== undefined && processedLiveCount >= opts.limit)) {
      entries.push(prev?.ttsStatus === 'synthesized' ? prev : baseEntry);
      continue;
    }

    if (!ttsClient) {
      throw new Error('internal error: ttsClient missing in dev_synthetic mode');
    }

    try {
      const { pcm: cleanPcm, sampleRate } = await ttsClient.synthesizeConsult(gc.id, gc.transcript);
      const noise = generateClinicNoise(noiseType, cleanPcm.length, gc.id, sampleRate);
      const noisyPcm = mixSpeechWithNoise(cleanPcm, noise, snrDb);
      const encoded = encodeOpus24kbps(noisyPcm, {
        sampleRate,
        ...(opts.opusRunner ? { runner: opts.opusRunner } : {}),
      });

      const ext = encoded.mimeType === 'audio/ogg' ? 'ogg' : 'webm';
      const audioFileName = `${gc.id}.${ext}`;
      const audioPath = join(clipsDir, audioFileName);
      writeFileSync(audioPath, encoded.bytes);

      const durationSeconds = Math.max(1, Math.round((noisyPcm.length / sampleRate) * 10) / 10);
      const clipCase = AudioClipCaseSchema.parse({
        id: gc.id,
        synthetic: true,
        title: gc.title,
        audioFile: audioFileName,
        mimeType: encoded.mimeType,
        durationSeconds,
        expected: gc.expected,
        referenceTranscript: gc.transcript,
      });
      writeJsonAtomic(join(clipsDir, `${gc.id}.json`), clipCase);

      const audioSha256 = sha256Hex(encoded.bytes);
      entries.push({
        ...baseEntry,
        mimeType: encoded.mimeType,
        audioFile: `../audio/clips/${audioFileName}`,
        audioSha256,
        audioBytes: encoded.bytes.byteLength,
        durationSeconds,
        ttsStatus: 'synthesized',
      });
      synthesizedNow += 1;
      processedLiveCount += 1;
      log(
        `synthetic-audio: ${gc.id} synthesized (${encoded.bytes.byteLength} B, ${encoded.mimeType}, ${noiseType}/${snrLevel} ${snrDb}dB)`,
      );

      // Persist manifest after each case so quota exhaustion or interruption resumes cleanly.
      writeJsonAtomic(manifestPath, buildManifest());
    } catch (err) {
      if (err instanceof RateLimitExhaustedError) {
        rateLimitStopped = true;
        entries.push(prev?.ttsStatus === 'synthesized' ? prev : baseEntry);
        log(`synthetic-audio: paused at ${gc.id} due to quota/rate limit (re-run to resume)`);
      } else {
        throw err;
      }
    }
  }

  const finalManifest = buildManifest();
  writeJsonAtomic(manifestPath, finalManifest);
  return {
    manifest: finalManifest,
    synthesizedNow,
    resumedExisting,
    skippedMock,
    rateLimitStopped,
  };
}
