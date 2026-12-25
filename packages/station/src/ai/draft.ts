import { RxDraftSchema, type RxDraft } from '@clinic-os/schemas';
import { AiError } from './errors';

/** The model answered, but not with a usable draft. */
export class DraftFormatError extends AiError {
  constructor(message: string) {
    super('provider', message);
    this.name = 'DraftFormatError';
  }
}

/**
 * Turn a model's text answer into a validated RxDraft. Errors name the provider and the
 * schema paths only: JSON.parse and Zod messages can quote the transcript, so they are dropped.
 */
export function parseDraftText(text: string, providerId: string): RxDraft {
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
  const parsed = RxDraftSchema.safeParse(raw);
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
