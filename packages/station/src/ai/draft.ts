import {
  DurationSchema,
  FrequencySchema,
  RouteSchema,
  RxDraftSchema,
  type RxDraft,
} from '@clinic-os/schemas';
import { AiError } from './errors';

/** The model answered, but not with a usable draft. */
export class DraftFormatError extends AiError {
  constructor(message: string) {
    super('provider', message);
    this.name = 'DraftFormatError';
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Turns a malformed frequency/route/duration value (e.g. "2-3 times a day") into `null`
 * so the row stays blank and blocks approval instead of rejecting the entire consultation draft.
 */
function coerceMalformedMedFields(raw: unknown): unknown {
  if (!isPlainObject(raw) || !Array.isArray(raw.medications)) return raw;
  return {
    ...raw,
    medications: raw.medications.map((item) => {
      if (!isPlainObject(item)) return item;
      const next: Record<string, unknown> = { ...item };
      if (
        next.frequency !== null &&
        next.frequency !== undefined &&
        !FrequencySchema.safeParse(next.frequency).success
      ) {
        next.frequency = null;
      }
      if (
        next.route !== null &&
        next.route !== undefined &&
        !RouteSchema.safeParse(next.route).success
      ) {
        next.route = null;
      }
      if (
        next.duration !== null &&
        next.duration !== undefined &&
        !DurationSchema.safeParse(next.duration).success
      ) {
        next.duration = null;
      }
      return next;
    }),
  };
}

export interface ParseDraftOptions {
  /** Audio-only extraction asks for `conversation` first and discards it immediately in memory. */
  stripConversation?: boolean;
}

/**
 * Turn a model's text answer into a validated RxDraft. Errors name the provider and the
 * schema paths only: JSON.parse and Zod messages can quote the transcript, so they are dropped.
 */
export function parseDraftText(
  text: string,
  providerId: string,
  options?: ParseDraftOptions,
): RxDraft {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  let raw: unknown;
  try {
    raw = JSON.parse(cleaned);
  } catch {
    throw new DraftFormatError(`${providerId}: response was not valid JSON`);
  }
  if (options?.stripConversation && isPlainObject(raw) && 'conversation' in raw) {
    const rest = { ...raw };
    delete rest.conversation;
    raw = rest;
  }
  const parsed = RxDraftSchema.safeParse(coerceMalformedMedFields(raw));
  if (!parsed.success) {
    const paths = parsed.error.issues.map((i) => i.path.map(String).join('.') || '(root)');
    const shown = paths.slice(0, 3).join(', ');
    const more = paths.length > 3 ? ` (+${paths.length - 3} more)` : '';
    throw new DraftFormatError(
      `${providerId}: response failed RxDraft validation at ${shown}${more}`,
    );
  }
  // Salt comes from the drug master, never the model (D-007): the allergy and duplicate-salt
  // checks must not run on a model-supplied salt.
  return {
    ...parsed.data,
    medications: parsed.data.medications.map((m) => ({ ...m, generic_salt: null })),
  };
}
