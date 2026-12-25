import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { RouteSchema, RxDraftSchema, type Route, type RxDraft } from '@clinic-os/schemas';
import {
  normalizeDurationString,
  normalizeFollowUpString,
  normalizeFrequencyString,
} from '../src/normalize';
import type { Speaker, Turn } from '../src/types';
import {
  decodePcm16,
  encodeWav,
  generateClinicNoise,
  mixSpeechWithNoise,
} from '../synthetic-audio/noise';
import { encodeOpus24kbps, type BinaryRunner } from '../synthetic-audio/opus';
import {
  SAMPLE_RATE_HZ,
  SNR_DB_BY_LEVEL,
  type NoiseType,
  type SnrLevel,
} from '../synthetic-audio/types';
import { AudioClipCaseSchema, type AudioClipCase, type AudioMimeType } from './types';

export const OwnerManifestEntrySchema = z.object({
  index: z.number().int().positive(),
  id: z.string().trim().min(1),
  wav_file: z.string().trim().min(1),
  script_file: z.string().trim().min(1),
  ground_truth_file: z.string().trim().min(1),
  duration_sec: z.number().positive(),
  sample_rate: z.number().int().positive().default(SAMPLE_RATE_HZ),
  channels: z.number().int().positive().default(1),
});
export type OwnerManifestEntry = z.infer<typeof OwnerManifestEntrySchema>;

export const OwnerGroundTruthDrugSchema = z.object({
  brand: z.string().trim().min(1),
  generic_salt: z.string().trim().min(1).nullable().optional(),
  dose: z.string().trim().min(1).nullable(),
  frequency: z.string().trim().min(1).nullable(),
  duration: z.string().trim().min(1).nullable(),
  route: z.string().trim().min(1).nullable(),
  instructions: z.string().trim().min(1).nullable(),
  source_quote: z.string().trim().min(1).nullable(),
});

export const OwnerGroundTruthSchema = z.object({
  drugs: z.array(OwnerGroundTruthDrugSchema),
  advice: z.array(z.string().trim().min(1)).default([]),
  follow_up: z.string().trim().min(1).nullable().default(null),
  expected_flags: z.array(z.string().trim().min(1)).default([]),
  not_prescribed_mentions: z.array(z.string().trim().min(1)).default([]),
});
export type OwnerGroundTruth = z.infer<typeof OwnerGroundTruthSchema>;

const SPEAKER_MAP: Readonly<Record<string, Speaker>> = {
  doctor: 'doctor',
  patient: 'patient',
  relative: 'relative',
  assistant: 'assistant',
};

const NOISE_TYPES: readonly NoiseType[] = ['fan', 'traffic', 'chatter'];
const SNR_LEVELS: readonly SnrLevel[] = ['high', 'medium', 'low'];

export function consultIdToClipId(id: string, fallbackIndex?: number): string {
  const m = /^consult(\d+)$/i.exec(id.trim());
  const num = m?.[1] ? Number(m[1]) : fallbackIndex;
  if (!num || !Number.isInteger(num) || num <= 0 || num > 999) {
    throw new Error(`Invalid consult id "${id}" for AudioClipCaseSchema (expected consultNN)`);
  }
  return `c${String(num).padStart(3, '0')}`;
}

export function parseScriptTurns(scriptText: string): Turn[] {
  const turns: Turn[] = [];
  for (const rawLine of scriptText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = /^([A-Za-z_ ]+):\s*(.+)$/.exec(line);
    if (!m?.[1] || !m[2]) {
      if (turns.length > 0) {
        const prev = turns[turns.length - 1];
        if (prev) prev.text = `${prev.text} ${line}`;
      }
      continue;
    }
    const speaker = SPEAKER_MAP[m[1].trim().toLowerCase()];
    if (!speaker) {
      throw new Error(`Unsupported speaker label "${m[1]}" in script`);
    }
    turns.push({ speaker, text: m[2].trim() });
  }
  if (turns.length === 0) {
    throw new Error('Script contains zero speaker turns');
  }
  return turns;
}

export function titleFromScript(index: number, turns: readonly Turn[]): string {
  const firstPatient = turns.find((t) => t.speaker === 'patient')?.text ?? turns[0]?.text ?? '';
  const cleaned = firstPatient.replace(/\s+/g, ' ').trim();
  if (!cleaned) return `Consult ${String(index).padStart(2, '0')}`;
  const snippet = cleaned.length > 72 ? `${cleaned.slice(0, 69)}...` : cleaned;
  return `Consult ${String(index).padStart(2, '0')}: ${snippet}`;
}

const ROUTE_ALIASES: Readonly<Record<string, Route>> = {
  'ear drops': 'otic',
  otic: 'otic',
  'eye drops': 'ophthalmic',
  ophthalmic: 'ophthalmic',
  'nasal drops': 'nasal',
  'nasal spray': 'nasal',
  inhaler: 'inhalation',
};

export function normalizeRouteString(raw: string): Route {
  const lower = raw.trim().toLowerCase();
  return RouteSchema.parse(ROUTE_ALIASES[lower] ?? lower);
}

export function mapGroundTruthToRxDraft(
  gt: OwnerGroundTruth,
  audioQuality: 'ok' | 'noisy' = 'ok',
): RxDraft {
  const medications = gt.drugs.map((d) => ({
    brand: d.brand,
    generic_salt: null,
    dose: d.dose,
    frequency:
      d.frequency !== null
        ? normalizeFrequencyString(d.frequency, { sourceQuote: d.source_quote })
        : null,
    duration: d.duration !== null ? normalizeDurationString(d.duration) : null,
    route: d.route !== null ? normalizeRouteString(d.route) : null,
    instructions: d.instructions,
    source_quote: d.source_quote,
    confidence: null,
  }));

  const follow_up =
    gt.follow_up !== null
      ? {
          ...normalizeFollowUpString(gt.follow_up),
          source_quote: null,
        }
      : null;

  return RxDraftSchema.parse({
    chief_complaints: [],
    diagnosis: [],
    investigations: [],
    advice: gt.advice.map((text) => ({ text, source_quote: null })),
    prior_meds_mentioned_not_prescribed: gt.not_prescribed_mentions.map((name) => ({
      name,
      source_quote: null,
    })),
    follow_up,
    audio_quality: audioQuality,
    medications,
  });
}

export function extractAllergiesFromFlags(flags: readonly string[]): string[] {
  const allergies: string[] = [];
  for (const flag of flags) {
    const m = /^allergy:(.+)$/i.exec(flag.trim());
    if (m?.[1]) allergies.push(m[1].trim().toLowerCase());
  }
  return [...new Set(allergies)];
}

export interface ImportOwnerSetOptions {
  manifestPath: string;
  outDir: string;
  withNoisy?: boolean;
  noisyAudioDir?: string;
  noisyOutDir?: string;
  allowWavFallback?: boolean;
  opusRunner?: BinaryRunner;
}

export interface ImportOwnerSetResult {
  count: number;
  outDir: string;
  clips: AudioClipCase[];
  noisyOutDir?: string;
  noisyFormat?: 'opus' | 'wav';
}

function buildNoisyClip(
  clip: AudioClipCase,
  cleanAudioPath: string,
  indexZeroBased: number,
  sampleRate: number,
  noisyAudioDir: string,
  allowWavFallback: boolean,
  opusRunner?: BinaryRunner,
): { noisyClip: AudioClipCase; format: 'opus' | 'wav' } {
  const wavBytes = new Uint8Array(readFileSync(cleanAudioPath));
  const speech = decodePcm16(wavBytes);
  const noiseType = NOISE_TYPES[indexZeroBased % NOISE_TYPES.length] ?? 'fan';
  const snrLevel =
    SNR_LEVELS[Math.floor(indexZeroBased / NOISE_TYPES.length) % SNR_LEVELS.length] ?? 'medium';
  const snrDb = SNR_DB_BY_LEVEL[snrLevel];
  const noise = generateClinicNoise(noiseType, speech.length, clip.id, sampleRate);
  const mixed = mixSpeechWithNoise(speech, noise, snrDb);

  let encodedBytes: Uint8Array;
  let ext: string;
  let mimeType: AudioMimeType;
  let format: 'opus' | 'wav';

  try {
    const opus = encodeOpus24kbps(mixed, {
      sampleRate,
      ...(opusRunner ? { runner: opusRunner } : {}),
    });
    encodedBytes = opus.bytes;
    mimeType = opus.mimeType;
    ext = opus.mimeType === 'audio/webm' ? 'webm' : 'ogg';
    format = 'opus';
  } catch (err) {
    if (!allowWavFallback) {
      throw err;
    }
    encodedBytes = encodeWav(mixed, sampleRate);
    mimeType = 'audio/wav';
    ext = 'wav';
    format = 'wav';
  }

  const audioFile = resolve(noisyAudioDir, `${clip.id}_${noiseType}_${snrLevel}.${ext}`);
  writeFileSync(audioFile, encodedBytes);

  const noisyClip = AudioClipCaseSchema.parse({
    ...clip,
    title: `${clip.title} [${noiseType} ${snrDb}dB]`,
    audioFile,
    mimeType,
    expected: {
      ...clip.expected,
      audio_quality: 'noisy',
    },
  });
  return { noisyClip, format };
}

export function importOwnerSyntheticSet(opts: ImportOwnerSetOptions): ImportOwnerSetResult {
  const manifestPath = resolve(opts.manifestPath);
  const manifestDir = dirname(manifestPath);
  const outDir = resolve(opts.outDir);

  const rawManifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown;
  const entries = z.array(OwnerManifestEntrySchema).min(1).parse(rawManifest);

  mkdirSync(outDir, { recursive: true });

  const noisyAudioDir = opts.withNoisy
    ? resolve(opts.noisyAudioDir ?? resolve(manifestDir, 'noisy'))
    : undefined;
  const noisyOutDir = opts.withNoisy
    ? resolve(opts.noisyOutDir ?? resolve(manifestDir, 'noisy-bakeoff'))
    : undefined;

  if (noisyAudioDir) mkdirSync(noisyAudioDir, { recursive: true });
  if (noisyOutDir) mkdirSync(noisyOutDir, { recursive: true });

  const clips: AudioClipCase[] = [];
  const noisyClips: AudioClipCase[] = [];
  let noisyFormat: 'opus' | 'wav' | undefined;

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry) continue;

    const audioPath = resolve(manifestDir, entry.wav_file);
    if (!existsSync(audioPath)) {
      throw new Error(`Missing clean WAV for ${entry.id}: ${audioPath}`);
    }
    const scriptText = readFileSync(resolve(manifestDir, entry.script_file), 'utf8');
    const turns = parseScriptTurns(scriptText);
    const gt = OwnerGroundTruthSchema.parse(
      JSON.parse(readFileSync(resolve(manifestDir, entry.ground_truth_file), 'utf8')) as unknown,
    );

    const clipId = consultIdToClipId(entry.id, entry.index);
    const expected = mapGroundTruthToRxDraft(gt, 'ok');
    const allergies = extractAllergiesFromFlags(gt.expected_flags);
    const drugSalts: Record<string, string> = {};
    for (const d of gt.drugs) {
      if (d.generic_salt) {
        drugSalts[d.brand] = d.generic_salt;
      }
    }

    const clip = AudioClipCaseSchema.parse({
      id: clipId,
      synthetic: true,
      title: titleFromScript(entry.index, turns),
      audioFile: audioPath,
      mimeType: 'audio/wav',
      durationSeconds: entry.duration_sec,
      expected,
      referenceTranscript: turns,
      ...(gt.expected_flags.length > 0 ? { expectedFlags: gt.expected_flags } : {}),
      ...(gt.not_prescribed_mentions.length > 0
        ? { notPrescribedMentions: gt.not_prescribed_mentions }
        : {}),
      ...(allergies.length > 0 ? { patientAllergies: allergies } : {}),
      ...(Object.keys(drugSalts).length > 0 ? { drugSalts } : {}),
    });

    writeFileSync(resolve(outDir, `${clip.id}.json`), `${JSON.stringify(clip, null, 2)}\n`, 'utf8');
    clips.push(clip);

    if (opts.withNoisy && noisyAudioDir && noisyOutDir) {
      const res = buildNoisyClip(
        clip,
        audioPath,
        i,
        entry.sample_rate,
        noisyAudioDir,
        Boolean(opts.allowWavFallback),
        opts.opusRunner,
      );
      noisyFormat = res.format;
      writeFileSync(
        resolve(noisyOutDir, `${res.noisyClip.id}.json`),
        `${JSON.stringify(res.noisyClip, null, 2)}\n`,
        'utf8',
      );
      noisyClips.push(res.noisyClip);
    }
  }

  writeFileSync(
    resolve(outDir, 'manifest.json'),
    `${JSON.stringify(
      {
        importedAt: new Date().toISOString(),
        sourceManifest: manifestPath,
        clipCount: clips.length,
        clips: clips.map((c) => ({
          id: c.id,
          durationSeconds: c.durationSeconds,
          medications: c.expected.medications.length,
          expectedFlags: c.expectedFlags ?? [],
          notPrescribedMentions: c.notPrescribedMentions ?? [],
        })),
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  if (opts.withNoisy && noisyOutDir) {
    writeFileSync(
      resolve(noisyOutDir, 'manifest.json'),
      `${JSON.stringify(
        {
          importedAt: new Date().toISOString(),
          sourceManifest: manifestPath,
          format: noisyFormat,
          clipCount: noisyClips.length,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
  }

  return {
    count: clips.length,
    outDir,
    clips,
    ...(noisyOutDir ? { noisyOutDir } : {}),
    ...(noisyFormat ? { noisyFormat } : {}),
  };
}

function main(): void {
  const defaultRoot = resolve(homedir(), 'ClinicOS-clips/synthetic');
  const { values } = parseArgs({
    options: {
      manifest: { type: 'string' },
      out: { type: 'string' },
      'with-noisy': { type: 'boolean', default: false },
      'noisy-dir': { type: 'string' },
      'noisy-out': { type: 'string' },
      'allow-wav-fallback': { type: 'boolean', default: false },
    },
  });

  const manifestPath = resolve(
    values.manifest ?? resolve(defaultRoot, 'manifest_consult01_to_consult40.json'),
  );
  const outDir = resolve(values.out ?? resolve(defaultRoot, 'bakeoff'));

  const res = importOwnerSyntheticSet({
    manifestPath,
    outDir,
    withNoisy: values['with-noisy'],
    ...(values['noisy-dir'] ? { noisyAudioDir: values['noisy-dir'] } : {}),
    ...(values['noisy-out'] ? { noisyOutDir: values['noisy-out'] } : {}),
    allowWavFallback: values['allow-wav-fallback'],
  });

  console.log(
    `import-owner-set: imported ${res.count} clips -> ${res.outDir}` +
      (res.noisyOutDir ? ` (noisy ${res.noisyFormat}: ${res.noisyOutDir})` : ''),
  );
}

const isEntrypoint = process.argv[1]?.endsWith('import-owner-set.ts');
if (isEntrypoint) {
  main();
}
