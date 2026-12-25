import type { AdminWhatsAppSetup, WhatsAppBlocker } from '../../lib/admin-api';

const STATE_WORDS = {
  waiting: 'The test message is waiting for WhatsApp’s answer.',
  sent: 'WhatsApp took the test message. It has not arrived yet.',
  delivered: 'The test message arrived.',
  read: 'The test message arrived and was read.',
} as const;

const FAILED_WORDS: Record<string, string> = {
  template_problem: 'Meta has not approved the text soma_report_ready yet.',
  account_problem: 'Meta refuses the keys or the account.',
  payment_problem: 'Meta has no working way to be paid for this account.',
  not_on_whatsapp: 'The test number may not be on WhatsApp.',
  test_number_only: 'The number must first be added as a test number at Meta.',
  opted_out: 'This number has blocked messages from the business.',
  held_by_whatsapp: 'WhatsApp held it back. Try again tomorrow.',
  busy: 'WhatsApp is busy. Try again in a few minutes.',
  unknown: 'WhatsApp did not answer, so it may still arrive.',
  keys_unreadable: 'The saved keys can’t be read. Save them again.',
};

export function testWords(test: AdminWhatsAppSetup['test']): string | null {
  if (!test) return null;
  if (test.state !== 'failed') return STATE_WORDS[test.state];
  return `The test message was not sent. ${FAILED_WORDS[test.reason ?? ''] ?? 'WhatsApp did not accept it.'}`;
}

export const BLOCKER_WORDS: Record<WhatsAppBlocker, string> = {
  no_keys: 'the keys are not saved',
  no_replies: 'the app secret and the verify token are not saved, so STOP can’t reach Soma',
  storage: 'storage in India is not ticked',
  consent_text:
    'the consent text doesn’t say yet that WhatsApp may handle a message outside India for a short time',
};

/** Steps that should be done before real messages, but don't stop them. */
export function missingSteps({ setup }: AdminWhatsAppSetup): string[] {
  return [
    setup.business ? null : 'the business check at Meta',
    setup.webhook ? null : 'the callback address',
    setup.texts ? null : 'Meta’s approval of the texts',
    setup.arrived ? null : 'a test message on your own number',
  ].filter((x) => x !== null);
}

const BLANK_WORDS = { clinic: 'the clinic’s name', date: 'the date', time: 'the time' } as const;

/** "{{1}} is the clinic’s name, {{2}} is the date." */
export const blanksWords = (blanks: readonly (keyof typeof BLANK_WORDS)[]): string =>
  `${blanks.map((b, i) => `{{${i + 1}}} is ${BLANK_WORDS[b]}`).join(', ')}.`;
