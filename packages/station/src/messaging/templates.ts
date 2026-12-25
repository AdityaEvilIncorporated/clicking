import { brand } from '@clinic-os/schemas';
import type { TemplateMessage } from '../integrations/whatsapp';

/*
 * The four messages Soma sends (T-053). The same words must be entered and approved in WhatsApp
 * Manager as "utility" templates; .collab/reports/T-053.md lists them ready to copy.
 *
 * A message holds the clinic's name, a date or time where needed, and a link that still asks for
 * the PIN. Never a patient's name, a medicine, a test, a result or a diagnosis (AGENTS A1.3).
 */

export const MESSAGE_KINDS = [
  'rx_ready',
  'followup_reminder',
  'appointment_reminder',
  'lab_ready',
] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];
export type MessageLanguage = 'en' | 'hi';

export const RX_LINK_BASE = `${brand.websiteUrl}/p/rx/`;

export interface TemplateDefinition {
  name: string;
  category: 'UTILITY';
  text: Record<MessageLanguage, { body: string; footer: string; button?: string }>;
  /** What {{1}}, {{2}} and {{3}} are. */
  blanks: readonly ('clinic' | 'date' | 'time')[];
  buttonUrl?: string;
}

const FOOTER = {
  en: 'Reply STOP to end messages.',
  hi: 'संदेश बंद करने के लिए "बंद" लिखकर भेजें।',
} as const;

export const TEMPLATES: Record<MessageKind, TemplateDefinition> = {
  rx_ready: {
    name: 'soma_prescription_ready',
    category: 'UTILITY',
    blanks: ['clinic'],
    buttonUrl: `${RX_LINK_BASE}{{1}}`,
    text: {
      en: {
        body: 'Your prescription from {{1}} is ready. Open it with the button below and your 4-digit PIN.',
        footer: FOOTER.en,
        button: 'Open prescription',
      },
      hi: {
        body: 'आपका पर्चा तैयार है। क्लिनिक: {{1}}। नीचे के बटन और अपने 4 अंकों के पिन से इसे खोलें।',
        footer: FOOTER.hi,
        button: 'पर्चा खोलें',
      },
    },
  },
  followup_reminder: {
    name: 'soma_followup_reminder',
    category: 'UTILITY',
    blanks: ['clinic', 'date'],
    text: {
      en: {
        body: 'Reminder from {{1}}: your next visit is due on {{2}}. Call the clinic if you need another day.',
        footer: FOOTER.en,
      },
      hi: {
        body: 'याद दिलाने के लिए: {{1}} में आपकी अगली विज़िट {{2}} को है। दिन बदलने के लिए क्लिनिक को फ़ोन करें।',
        footer: FOOTER.hi,
      },
    },
  },
  appointment_reminder: {
    name: 'soma_appointment_reminder',
    category: 'UTILITY',
    blanks: ['clinic', 'date', 'time'],
    text: {
      en: {
        body: 'Reminder from {{1}}: your appointment is on {{2}} at {{3}}. Call the clinic to change or cancel it.',
        footer: FOOTER.en,
      },
      hi: {
        body: 'याद दिलाने के लिए: {{1}} में आपका अपॉइंटमेंट {{2}} को {{3}} है। बदलने या रद्द करने के लिए क्लिनिक को फ़ोन करें।',
        footer: FOOTER.hi,
      },
    },
  },
  lab_ready: {
    name: 'soma_report_ready',
    category: 'UTILITY',
    blanks: ['clinic'],
    text: {
      en: {
        body: 'A report is ready for you at {{1}}. Please visit or call the clinic to collect it.',
        footer: FOOTER.en,
      },
      hi: {
        body: 'आपकी रिपोर्ट {{1}} में तैयार है। इसे लेने के लिए क्लिनिक आएँ या फ़ोन करें।',
        footer: FOOTER.hi,
      },
    },
  },
};

export interface MessageDetails {
  /** YYYY-MM-DD */
  date?: string;
  /** HH:MM, 24 hours */
  time?: string;
}

function dateWords(iso: string, language: MessageLanguage): string {
  const at = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(at.getTime())) throw new TypeError('date must be YYYY-MM-DD');
  return new Intl.DateTimeFormat(language === 'hi' ? 'hi-IN' : 'en-IN', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(at);
}

function timeWords(hhmm: string, language: MessageLanguage): string {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!m) throw new TypeError('time must be HH:MM');
  const h = Number(m[1]);
  const clock = `${h % 12 || 12}:${m[2] ?? '00'}`;
  if (language === 'en') return `${clock} ${h < 12 ? 'am' : 'pm'}`;
  const part = h < 12 ? 'सुबह' : h < 16 ? 'दोपहर' : h < 20 ? 'शाम' : 'रात';
  return `${part} ${clock} बजे`;
}

/** Fills a template. Throws when a needed date or time is missing. */
export function buildMessage(input: {
  kind: MessageKind;
  language: MessageLanguage;
  clinicName: string;
  details?: MessageDetails;
  /** rx_ready only: the share token at the end of the link. */
  linkToken?: string;
}): TemplateMessage {
  const { kind, language, details = {} } = input;
  const template = TEMPLATES[kind];
  if ((template.buttonUrl !== undefined) !== (input.linkToken !== undefined)) {
    throw new TypeError('linkToken belongs to rx_ready');
  }
  const values = {
    // Meta refuses line breaks and long runs of spaces in a blank.
    clinic: () => input.clinicName.replace(/\s+/g, ' ').trim().slice(0, 80) || 'your clinic',
    date: () => dateWords(details.date ?? '', language),
    time: () => timeWords(details.time ?? '', language),
  };
  return {
    name: template.name,
    language,
    body: template.blanks.map((blank) => values[blank]()),
    ...(input.linkToken === undefined ? {} : { buttonSuffix: input.linkToken }),
  };
}
