import { z } from 'zod';
import {
  LanguageSchema,
  NonEmptyStringSchema,
  TimestampSchema,
  UuidSchema,
  type Language,
} from './common';

export const ConsentPurposeSchema = z.enum(['ambient_recording', 'whatsapp_rx', 'abdm_share']);
export type ConsentPurpose = z.infer<typeof ConsentPurposeSchema>;

/** One consent decision. Withdrawal is a new row with granted=false, never an update. */
export const ConsentSchema = z.strictObject({
  id: UuidSchema,
  clinic_id: UuidSchema,
  patient_id: UuidSchema,
  purpose: ConsentPurposeSchema,
  granted: z.boolean(),
  /** Version of the notice the patient was shown, e.g. "2026-12-v1". */
  notice_version: NonEmptyStringSchema,
  language: LanguageSchema,
  recorded_by: UuidSchema,
  recorded_at: TimestampSchema,
});
export type Consent = z.infer<typeof ConsentSchema>;

/**
 * The version of the notice below. Change it whenever a word of the notice changes: agreements to
 * an older version then stop counting, and every patient is asked again (T-093). The wording is a
 * draft until a lawyer has checked it.
 */
export const CONSENT_NOTICE_VERSION = '2026-12-v1';

/** What the patient is shown when staff ask, in one language at a time. */
export const CONSENT_NOTICES: Record<
  Language,
  { ambient_recording: string; whatsapp_rx: string; without_recording: string }
> = {
  en: {
    ambient_recording: 'Voice scribe consent (DPDP · audio deleted within 5 minutes)',
    whatsapp_rx: 'Send approved prescription on WhatsApp',
    without_recording: 'Consult recording stays disabled unless consent is granted.',
  },
  hi: {
    ambient_recording: 'आवाज़ रिकॉर्डिंग सहमति (DPDP · ऑडियो 5 मिनट में हटा दिया जाएगा)',
    whatsapp_rx: 'स्वीकृत पर्चा WhatsApp पर भेजें',
    without_recording: 'सहमति के बिना परामर्श ऑडियो रिकॉर्डिंग बंद रहेगी।',
  },
};

/** The consents staff ask for at the clinic. */
export const AskedConsentSchema = ConsentPurposeSchema.extract([
  'ambient_recording',
  'whatsapp_rx',
]);
export type AskedConsent = z.infer<typeof AskedConsentSchema>;

/** A patient's latest answer to one question. */
export type ConsentAnswer = Pick<
  Consent,
  'granted' | 'notice_version' | 'language' | 'recorded_at'
>;

export type ConsentStanding = 'agreed' | 'declined' | 'outdated' | 'unanswered';

/**
 * Where a patient stands after their latest answer. Only `agreed` allows anything: no answer is not
 * an agreement, and neither is one given to an older notice.
 */
export function consentStanding(
  latest: Pick<Consent, 'granted' | 'notice_version'> | null | undefined,
): ConsentStanding {
  if (!latest) return 'unanswered';
  if (!latest.granted) return 'declined';
  return latest.notice_version === CONSENT_NOTICE_VERSION ? 'agreed' : 'outdated';
}

/** Words for the answer itself, next to the notice. */
export const CONSENT_ANSWERS: Record<Language, { yes: string; no: string; undo: string }> = {
  en: { yes: 'Agrees', no: 'Says no', undo: 'Undo' },
  hi: { yes: 'सहमत हैं', no: 'मना करते हैं', undo: 'चुनाव हटाएँ' },
};

/** The clinic's date for an answer, e.g. `24 Dec 2026`. */
export function formatConsentDate(recordedAt: string, language: Language): string {
  return new Intl.DateTimeFormat(language === 'hi' ? 'hi-IN' : 'en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  }).format(new Date(recordedAt));
}

/** One line saying where the patient stands, e.g. `Agreed on 24 Dec 2026`. */
export function describeConsent(
  latest: ConsentAnswer | null | undefined,
  language: Language,
): string {
  const on = latest ? formatConsentDate(latest.recorded_at, language) : '';
  const lines: Record<Language, Record<ConsentStanding, string>> = {
    en: {
      agreed: `Agreed on ${on}`,
      declined: `Said no on ${on}`,
      outdated: `Agreed to an older notice on ${on}. Ask again.`,
      unanswered: 'No answer yet. This counts as not agreed.',
    },
    hi: {
      agreed: `${on} को सहमति दी`,
      declined: `${on} को मना किया`,
      outdated: `${on} को पुरानी सूचना पर सहमति दी थी। फिर से पूछें।`,
      unanswered: 'अभी कोई जवाब नहीं। इसे सहमति नहीं माना जाएगा।',
    },
  };
  return lines[language][consentStanding(latest)];
}
