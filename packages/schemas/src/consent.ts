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
 * an older version then stop counting, and every patient is asked again (T-093). The database holds
 * the same version for its own checks: replace app.consent_notice_version() in a new patient
 * migration at the same time (0031; a test compares the two). v2 was never shown to anyone, but
 * made-up load test data carries it, so it is skipped.
 */
export const CONSENT_NOTICE_VERSION = '2026-12-v4';

/** Saved when a page did not say which notice it showed. It never counts as an agreement. */
export const NOTICE_NOT_REPORTED = 'not reported';

/**
 * What the patient is shown, in one language at a time: at the front desk, on their record and on
 * the self check-in page.
 *
 * DRAFT (T-138): no lawyer has read these words, and the Hindi needs a Hindi speaker's check. They
 * say what Soma does, and what Google may do with a recording its checks flag (T-095: the owner's
 * decision). The clinic agreement uses the same words for that: change both together. They promise
 * nothing about copies that WhatsApp keeps.
 */
export const CONSENT_NOTICES: Record<
  Language,
  { ambient_recording: string; whatsapp_rx: string; without_recording: string }
> = {
  en: {
    ambient_recording:
      'Your consultation is recorded to write your prescription. Google’s computers write the draft, and may handle the sound outside India. Google’s automatic checks may flag a recording. If that happens, Google’s authorised staff may listen to it, and Google may keep it for up to 90 days. We may not be able to have it deleted sooner. Soma deletes its own copy of the sound within 5 minutes after the consultation. The doctor checks every line. If you say no, your care stays the same. You can take your yes back at any time.',
    whatsapp_rx:
      'We send you a link to your prescription, visit reminders, and a message when a lab report is ready, on WhatsApp. WhatsApp may handle a message outside India for a short time. If you say no, your care stays the same. You can take your yes back at any time.',
    without_recording: 'Without a yes, the consultation is not recorded.',
  },
  hi: {
    ambient_recording:
      'आपका पर्चा लिखने के लिए परामर्श की आवाज़ रिकॉर्ड की जाती है। पर्चे का मसौदा Google के कंप्यूटर लिखते हैं, और वे आवाज़ को भारत के बाहर भी प्रोसेस कर सकते हैं। Google की स्वचालित जाँच किसी रिकॉर्डिंग को जाँच के लिए चुन सकती है। ऐसा होने पर Google के अधिकृत कर्मचारी उसे सुन सकते हैं और Google उसे 90 दिन तक रख सकता है। हो सकता है कि हम उसे पहले न मिटवा सकें। Soma अपने पास रखी आवाज़ को परामर्श के बाद 5 मिनट के भीतर मिटा देता है। डॉक्टर हर लाइन जाँचते हैं। मना करने पर भी आपका इलाज वैसा ही रहेगा। आप अपनी सहमति कभी भी वापस ले सकते हैं।',
    whatsapp_rx:
      'हम आपको WhatsApp पर पर्चे का लिंक, अगली विज़िट की याद और लैब रिपोर्ट तैयार होने का संदेश भेजते हैं। WhatsApp संदेश को थोड़े समय के लिए भारत के बाहर प्रोसेस कर सकता है। मना करने पर भी आपका इलाज वैसा ही रहेगा। आप अपनी सहमति कभी भी वापस ले सकते हैं।',
    without_recording: 'सहमति के बिना परामर्श रिकॉर्ड नहीं किया जाएगा।',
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
 * Where a patient stands after their latest answer: the only place in TypeScript that decides it
 * (app.latest_consent() is the one in SQL). Only `agreed` allows anything: no answer is not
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
