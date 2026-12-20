/*
 * Errors from the AI layer. Messages carry only a provider id, an HTTP status, a host or a
 * schema path: never audio, transcripts, drafts, response bodies, keys or URLs with paths
 * (AGENTS A1.3). No `cause` is attached, because an underlying error (JSON.parse, Zod) can
 * quote the text it failed on.
 */

export type AiErrorCode =
  /** A call or config would take data outside India, or the dev key reached production. */
  | 'residency'
  /** AI_MODE or a provider setting is missing or invalid. */
  | 'config'
  /** The provider answered with an error or with output we can't use. */
  | 'provider'
  /** The caller passed unusable input (empty audio, unsupported mime type). */
  | 'input'
  /** The egress guard refused an outbound request. */
  | 'egress';

export class AiError extends Error {
  readonly code: AiErrorCode;

  constructor(code: AiErrorCode, message: string) {
    super(message);
    this.name = 'AiError';
    this.code = code;
  }
}
