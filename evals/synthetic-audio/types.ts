import { z } from 'zod';
import { CaseTagSchema, SpecialtySchema, type Speaker } from '../src/types';

export const SAMPLE_RATE_HZ = 24_000;
export const OPUS_BITRATE_KBPS = 24;

export const NoiseTypeSchema = z.enum(['fan', 'traffic', 'chatter']);
export type NoiseType = z.infer<typeof NoiseTypeSchema>;

export const SnrLevelSchema = z.enum(['high', 'medium', 'low']);
export type SnrLevel = z.infer<typeof SnrLevelSchema>;

export const SNR_DB_BY_LEVEL: Record<SnrLevel, number> = {
  high: 20,
  medium: 12,
  low: 5,
};

export const VoiceGenderSchema = z.enum(['male', 'female']);
export type VoiceGender = z.infer<typeof VoiceGenderSchema>;

export const VoiceProfileSchema = z.strictObject({
  voiceName: z.string().min(1),
  gender: VoiceGenderSchema,
  roleLabel: z.string().min(1),
});
export type VoiceProfile = z.infer<typeof VoiceProfileSchema>;

/**
 * Gemini AI Studio prebuilt TTS voices assigned by speaker role so doctor and patient
 * always use distinct voices across male and female registers.
 */
export const DEFAULT_SPEAKER_VOICES: Record<Speaker, VoiceProfile> = {
  doctor: { voiceName: 'Charon', gender: 'male', roleLabel: 'Doctor' },
  patient: { voiceName: 'Kore', gender: 'female', roleLabel: 'Patient' },
  relative: { voiceName: 'Aoede', gender: 'female', roleLabel: 'Relative' },
  assistant: { voiceName: 'Puck', gender: 'male', roleLabel: 'Assistant' },
};

export const TtsStatusSchema = z.enum(['skipped_mock', 'synthesized']);
export type TtsStatus = z.infer<typeof TtsStatusSchema>;

export const SyntheticAudioManifestEntrySchema = z.strictObject({
  caseId: z.string().regex(/^c\d{3}$/),
  title: z.string().min(1),
  specialty: SpecialtySchema,
  tags: z.array(CaseTagSchema).min(1),
  turnCount: z.number().int().positive(),
  speakers: z.array(z.enum(['doctor', 'patient', 'relative', 'assistant'])).min(1),
  voices: z.record(z.string(), VoiceProfileSchema),
  noiseType: NoiseTypeSchema,
  snrLevel: SnrLevelSchema,
  snrDb: z.number(),
  codec: z.literal('opus'),
  bitrateKbps: z.literal(OPUS_BITRATE_KBPS),
  mimeType: z.enum(['audio/webm', 'audio/ogg']),
  audioFile: z.string().min(1),
  expectedFile: z.string().min(1),
  scriptSha256: z.string().regex(/^[0-9a-f]{64}$/),
  audioSha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  audioBytes: z.number().int().nonnegative().nullable(),
  durationSeconds: z.number().positive().nullable(),
  ttsStatus: TtsStatusSchema,
});
export type SyntheticAudioManifestEntry = z.infer<typeof SyntheticAudioManifestEntrySchema>;

export const SyntheticAudioManifestSchema = z.strictObject({
  version: z.literal(1),
  synthetic: z.literal(true),
  generatedAt: z.string().min(1),
  aiMode: z.enum(['mock', 'dev_synthetic']),
  ttsModel: z.string().min(1),
  sampleRateHz: z.literal(SAMPLE_RATE_HZ),
  codec: z.literal('opus'),
  bitrateKbps: z.literal(OPUS_BITRATE_KBPS),
  noiseSource: z.string().min(1),
  caseCount: z.number().int().nonnegative(),
  synthesizedCount: z.number().int().nonnegative(),
  entries: z.array(SyntheticAudioManifestEntrySchema),
});
export type SyntheticAudioManifest = z.infer<typeof SyntheticAudioManifestSchema>;
