import { z } from 'zod';
import { AiError } from './errors';

/*
 * AI_MODE (D-027, AGENTS A1.4):
 *   mock           no AI network calls at all (CI default)
 *   dev_synthetic  synthetic data only; the only mode where GEMINI_DEV_SYNTHETIC_API_KEY works
 *   vertex_mumbai  anything real: India-only providers, strict egress allowlist
 */
export const AI_MODES = ['mock', 'dev_synthetic', 'vertex_mumbai'] as const;
export const AiModeSchema = z.enum(AI_MODES);
export type AiMode = z.infer<typeof AiModeSchema>;

/**
 * T-095: paid Google Cloud outside India, for one or two consenting clinics. AI_MODE can never be
 * set to this, because it would then apply to every clinic. Only createGoogleClinicProvider()
 * works in it, for a clinic whose switch, test, limit and agreements the API has checked.
 */
export const GOOGLE_CLINIC_MODE = 'vertex_global';
export type GoogleClinicMode = typeof GOOGLE_CLINIC_MODE;

/** Environment as a plain record: Workers bindings or process.env. */
export type AiEnv = Readonly<Record<string, string | undefined>>;

export interface AiStartupConfig {
  mode: AiMode;
}

const blankToUndefined = (v: unknown): unknown =>
  typeof v === 'string' && v.trim() === '' ? undefined : v;

const StartupSchema = z.object({
  AI_MODE: z.preprocess(blankToUndefined, AiModeSchema.default('mock')),
  GEMINI_DEV_SYNTHETIC_API_KEY: z.preprocess(blankToUndefined, z.string().optional()),
});

/**
 * Validate AI_MODE at startup. Unknown value → throws. Unset or blank → `mock`.
 * Under `vertex_mumbai` a set GEMINI_DEV_SYNTHETIC_API_KEY throws: the dev key must never
 * be present in production (D-027).
 */
export function parseAiEnv(env: AiEnv): AiStartupConfig {
  const parsed = StartupSchema.safeParse({
    AI_MODE: env.AI_MODE,
    GEMINI_DEV_SYNTHETIC_API_KEY: env.GEMINI_DEV_SYNTHETIC_API_KEY,
  });
  if (!parsed.success) {
    // Name the allowed values only; never echo env values.
    throw new AiError('config', `AI_MODE must be one of ${AI_MODES.join(' | ')}`);
  }
  const mode = parsed.data.AI_MODE;
  if (mode === 'vertex_mumbai' && parsed.data.GEMINI_DEV_SYNTHETIC_API_KEY !== undefined) {
    throw new AiError(
      'residency',
      'GEMINI_DEV_SYNTHETIC_API_KEY is set while AI_MODE=vertex_mumbai; remove it from this environment',
    );
  }
  return { mode };
}
