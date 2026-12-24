// What staff see about a message. No imports, so any screen can use it.

export type DeliveryState = 'waiting' | 'sent' | 'delivered' | 'read' | 'failed';

export interface Delivery {
  state: DeliveryState;
  /** Why it failed, as a code. */
  reason: string | null;
}

type Language = 'en' | 'hi';

const STATE_WORDS: Record<Language, Record<DeliveryState, string>> = {
  en: {
    waiting: 'Waiting to send',
    sent: 'Sent',
    delivered: 'Delivered',
    read: 'Read',
    failed: 'Not sent',
  },
  hi: {
    waiting: 'भेजा जाना बाकी है',
    sent: 'भेजा गया',
    delivered: 'पहुँच गया',
    read: 'पढ़ लिया गया',
    failed: 'नहीं भेजा गया',
  },
};

const REASON_WORDS: Record<string, Record<Language, string>> = {
  off: {
    en: 'automatic sending is off',
    hi: 'अपने आप भेजना बंद है',
  },
  no_consent: {
    en: 'the patient has not agreed to WhatsApp messages',
    hi: 'रोगी ने व्हाट्सऐप संदेश की सहमति नहीं दी है',
  },
  opted_out: {
    en: 'the patient asked for no more messages',
    hi: 'रोगी ने संदेश बंद करने को कहा है',
  },
  limit_reached: {
    en: 'this month’s message limit is reached',
    hi: 'इस महीने की संदेश सीमा पूरी हो गई है',
  },
  not_on_whatsapp: {
    en: 'this number may not be on WhatsApp',
    hi: 'शायद यह नंबर व्हाट्सऐप पर नहीं है',
  },
  not_needed: {
    en: 'it was no longer needed',
    hi: 'अब इसकी ज़रूरत नहीं थी',
  },
  too_late: {
    en: 'it was too late to be useful',
    hi: 'बहुत देर हो चुकी थी',
  },
  test_number_only: {
    en: 'only test numbers can get messages for now',
    hi: 'अभी केवल परीक्षण नंबरों पर संदेश जाते हैं',
  },
  unknown: {
    en: 'WhatsApp did not answer, so it may have arrived',
    hi: 'व्हाट्सऐप से उत्तर नहीं मिला, हो सकता है संदेश पहुँच गया हो',
  },
};
const OTHER_REASON: Record<Language, string> = {
  en: 'WhatsApp did not accept it',
  hi: 'व्हाट्सऐप ने इसे स्वीकार नहीं किया',
};

/** "Delivered", or "Not sent: this number may not be on WhatsApp". */
export function deliveryWords(delivery: Delivery, language: Language = 'en'): string {
  const word = STATE_WORDS[language][delivery.state];
  if (delivery.state !== 'failed') return word;
  return `${word}: ${(REASON_WORDS[delivery.reason ?? ''] ?? OTHER_REASON)[language]}`;
}
