import { z } from 'zod';
import { RxDraftSchema } from '@clinic-os/schemas';
import { TurnSchema } from '../src/types';

export const AudioMimeTypeSchema = z.enum(['audio/webm', 'audio/ogg', 'audio/wav', 'audio/mpeg']);
export type AudioMimeType = z.infer<typeof AudioMimeTypeSchema>;

/**
 * Manifest for one synthetic/consented Hinglish audio clip used in the T-012 / T-032 bake-off.
 * Audio bytes stay local (git-ignored) and are never committed to the repo (D-004).
 */
export const AudioClipCaseSchema = z.strictObject({
  id: z.string().regex(/^c\d{3}$/, 'clip id must look like c001'),
  synthetic: z.literal(true),
  title: z.string().trim().min(1),
  /** One file, or the 10-second WebM pieces the browser recorder sends, in order (T-125). */
  audioFile: z.union([z.string().trim().min(1), z.array(z.string().trim().min(1)).min(1)]),
  mimeType: AudioMimeTypeSchema,
  durationSeconds: z.number().positive().max(1800),
  expected: RxDraftSchema,
  referenceTranscript: z.array(TurnSchema).min(1).optional(),
  expectedFlags: z.array(z.string().trim().min(1)).optional(),
  notPrescribedMentions: z.array(z.string().trim().min(1)).optional(),
  patientAllergies: z.array(z.string().trim().min(1)).optional(),
  drugSalts: z.record(z.string().trim().min(1), z.string().trim().min(1)).optional(),
});
export type AudioClipCase = z.infer<typeof AudioClipCaseSchema>;

export const BakeoffCandidateIdSchema = z.enum([
  'mock-vertex',
  'mock-azure-bedrock',
  'gemini-dev',
  'vertex-audio',
  'google-paid',
  'azure-asr-bedrock-llm',
]);
export type BakeoffCandidateId = z.infer<typeof BakeoffCandidateIdSchema>;

export interface TokenUsage {
  audioSeconds: number;
  inputTextTokens: number;
  outputTextTokens: number;
}
