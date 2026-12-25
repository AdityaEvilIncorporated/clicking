// Paid Google for one or two consenting clinics (T-095): why a recording may not be sent, in words
// for the doctor. Kept free of imports, because the consult screen and both voice docks load it.
// The database decides (control 0031, app.google_scribe_missing); these are only the names it uses.

export const GOOGLE_REFUSALS = {
  google_agreement_missing:
    'Voice is off: the clinic agreement is not marked as in use yet. Type the prescription.',
  google_consent_form_missing:
    'Voice is off: the patient notice about Google is not marked as in use yet. Type the prescription.',
  google_memory_on:
    'Voice is off: Google’s temporary copy is not marked as switched off yet. Type the prescription.',
  google_test_missing:
    'Voice is off: this clinic’s voice test has not passed for the model in use. Type the prescription.',
  google_limit_reached:
    'Voice is off: this clinic has reached its monthly voice limit. Type the prescription.',
  google_not_connected:
    'Voice is off: the paid Google account is not connected. Type the prescription.',
} as const;

export type GoogleRefusal = keyof typeof GOOGLE_REFUSALS;

export const GOOGLE_REFUSAL_CODES = Object.keys(GOOGLE_REFUSALS) as GoogleRefusal[];

export const isGoogleRefusal = (code: string): code is GoogleRefusal =>
  Object.hasOwn(GOOGLE_REFUSALS, code);

/** What the docks and the consult screen need to know about a clinic that uses paid Google. */
export interface GoogleScribeState {
  /** Why no sound may be sent now. */
  refusal: GoogleRefusal | null;
  /** Why no new recording may start. Also set when too little of the limit is left for a visit. */
  startRefusal: GoogleRefusal | null;
}
