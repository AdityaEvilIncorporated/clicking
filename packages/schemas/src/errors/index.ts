import { z } from 'zod';

/*
 * The one list of stable error codes (T-080). A code never changes meaning once released: screens,
 * logs and support all key on it. Each message is safe to show to a clinic: plain words, and never
 * a patient detail, a database message or a secret.
 */
export const ERROR_MESSAGES = {
  // Unexpected failures
  INTERNAL_ERROR: 'Something went wrong on our side. Please try again.',
  DATABASE_ERROR: 'We could not save or load this. Please try again.',
  DATABASE_UNAVAILABLE: 'We cannot reach the clinic records right now. Try again in a minute.',

  // The request
  BAD_REQUEST: 'This request could not be understood. Refresh the page and try again.',
  VALIDATION_ERROR: 'Some details are missing or not valid. Check the form and try again.',
  NOT_FOUND: 'We could not find what you asked for.',
  CONFLICT: 'Someone else has already changed this. Refresh the page and try again.',
  RATE_LIMITED: 'Too many tries. Wait a minute and try again.',
  INVALID_PHONE: 'This phone number is not valid. Check it and try again.',
  INVALID_REFERENCE: 'Something this refers to no longer exists. Refresh the page and try again.',
  DUPLICATE_REQUEST: 'This was already sent.',
  DUPLICATE_KEY: 'This already exists.',
  FILE_TOO_LARGE: 'This file is too large.',

  // Sign-in and access
  UNAUTHENTICATED: 'Please sign in to continue.',
  FORBIDDEN: 'You do not have access to this. Ask the clinic owner if you need it.',
  TWO_FACTOR_REQUIRED: 'Enter the code from your authenticator app to continue.',
  CLINIC_REQUIRED: 'Choose a clinic to continue.',
  CLINIC_NOT_FOUND: 'We could not find this clinic.',
  CLINIC_LIMIT: 'This account has reached its limit of clinics.',
  ADD_CLINIC_OFF: 'Adding clinics is not switched on for you. Ask Soma support to turn it on.',
  ADD_DOCTOR_OFF:
    'Your clinic is set up for one doctor. Ask Soma support to switch on Multiple doctors.',
  NOT_OWNER: 'Only the clinic owner can do this.',
  DOCK_DISABLED: 'This feature is not switched on for your clinic.',

  // Prescriptions
  INCOMPLETE_RX: 'Some medicine details are still empty. Fill them in before approving.',
  SAFETY_OVERRIDE_REQUIRED: 'A safety check needs your reason before you can approve.',
  UNGROUNDED_UNCONFIRMED: 'Confirm or remove the highlighted medicines before approving.',
  COPIED_DOSE_UNCONFIRMED:
    'Confirm each dose copied from the last visit, or change it, before approving.',
  PRESCRIPTION_NOT_APPROVED: 'Approve the prescription first.',
  SCRIBE_GATE_FAILED: 'The voice scribe is not switched on for this clinic yet.',

  // Shared prescription links and public pages
  TOKEN_NOT_FOUND: 'This link is not valid. Ask the clinic for a new one.',
  TOKEN_EXPIRED: 'This link has expired. Ask the clinic for a new one.',
  PIN_REQUIRED: 'Enter the PIN to open this prescription.',
  INVALID_PIN: 'That PIN is not correct.',
  INVALID_PIN_FORMAT: 'The PIN must be 4 digits.',
  PIN_LOCKED: 'Too many wrong PINs. Wait a few minutes and try again.',
  PDF_NOT_FOUND: 'The prescription file is not ready yet.',
  INVALID_PDF: 'This file is not a valid PDF.',
  SLOT_TAKEN: 'This time was just taken. Choose another one.',
  DEVICE_NOT_FOUND: 'This screen is not linked to a clinic.',

  // Setup
  AUTH_MISCONFIGURED: 'Sign-in is not set up correctly. Please contact support.',
  RATE_LIMIT_NOT_CONFIGURED: 'Sign-in is not available right now. Please contact support.',
  AUTH_NOT_CONFIGURED: 'Sign-in is not set up yet. Please contact support.',
  DB_NOT_CONFIGURED: 'The clinic records are not set up yet. Please contact support.',
  PATIENT_DB_UNAVAILABLE: 'We cannot reach the clinic records right now. Try again in a minute.',
  STORAGE_NOT_CONFIGURED: 'File storage is not set up yet. Please contact support.',
  OTP_NOT_CONFIGURED: 'Sign-in codes cannot be sent yet. Please contact support.',
  WABA_NOT_CONFIGURED: 'WhatsApp messages are not set up yet.',
  ENCRYPTION_KEY_ERROR: 'Secure storage is not set up correctly. Please contact support.',
  INTEGRATION_CONFIG_ERROR: 'This connection is not set up correctly. Check its settings.',
  CONNECTION_TEST_FAILED: 'The connection test failed. Check the settings and try again.',
  MODE_GUARD_VIOLATION: 'This setting is not allowed in the current data mode.',
  REAL_MODE_BLOCKED: 'Real data mode cannot be switched on yet.',

  // The every-minute audio cleanup (logs only)
  SWEEPER_STORAGE_MISCONFIGURED: 'Audio cleanup: file storage is only half set up.',
  SWEEPER_STORAGE_NOT_CONFIGURED: 'Audio cleanup: no audio storage is set up.',
  SWEEPER_AUDIO_LATE: 'Audio cleanup: some recordings were kept longer than 5 minutes.',
  SWEEPER_DEFERRED: 'Audio cleanup: some recordings were left for the next run.',
  SWEEPER_AUDIT_FAILED: 'Audio cleanup: a deletion could not be written to the audit log.',
  SWEEPER_RUN_FAILED: 'Audio cleanup: the run failed and will retry in a minute.',

  // Automatic WhatsApp messages (logs only)
  WHATSAPP_RUN_FAILED: 'WhatsApp messages: the run failed and will retry in 5 minutes.',

  // Clinic autopay (logs only)
  AUTOPAY_NOT_CONNECTED: 'Autopay: clinics have autopay, but no payment company is connected.',
  AUTOPAY_CLINIC_FAILED: 'Autopay: one clinic could not be updated. The next run tries again.',
  AUTOPAY_RUN_FAILED: 'Autopay: the run failed and will retry in an hour.',
  BILL_EMAIL_FAILED: 'Bills: an email did not go out and will be tried again.',
} as const;

export type ErrorCode = keyof typeof ERROR_MESSAGES;
export const ERROR_CODES = Object.keys(ERROR_MESSAGES) as ErrorCode[];
export const ErrorCodeSchema = z.enum(ERROR_CODES);

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.hasOwn(ERROR_MESSAGES, value);
}

/** Random and meaningless on its own: it only links a reply to its log line. */
export const SUPPORT_REF_PATTERN = /^ERR-[0-9A-HJKMNP-TV-Z]{8}$/;
export const SupportRefSchema = z.string().regex(SUPPORT_REF_PATTERN);

/** The reply for any unexpected failure. `error` is the older field that screens still read. */
export const ErrorReplySchema = z.object({
  ok: z.literal(false),
  error: z.string(),
  code: ErrorCodeSchema,
  message: z.string(),
  support_ref: SupportRefSchema,
});
export type ErrorReply = z.infer<typeof ErrorReplySchema>;
