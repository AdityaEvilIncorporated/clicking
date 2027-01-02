// The words that a clinic's owner agrees to (T-182). They come from the legal drafts of pull request
// 63, without the parts that only work on paper. No lawyer has reviewed them, and the text says so.
//
// Change the words only together with AGREEMENT_VERSION, and show the owner of Soma the new words
// first. What a clinic agreed to earlier is stored whole and never changes.
import { brand, isUnbuiltFeature } from '@clinic-os/schemas';

export const AGREEMENT_VERSION = '2027-01-v2';

export type AgreementBlock =
  { p: string } | { list: string[] } | { steps: string[] } | { rows: [string, string][] };

export interface AgreementPart {
  title: string;
  blocks: AgreementBlock[];
}

export interface AgreementDocument {
  version: string;
  title: string;
  /** What a doctor must see without opening anything: the price and what to know first. */
  first: AgreementPart[];
  terms: AgreementPart[];
  /** Beside the box that must be ticked. */
  statement: string;
  /** Beside the second box, which may stay empty. null: the clinic has no voice feature. */
  voice: string | null;
}

/** AnAtom's own details (control 0042, agreement_provider). */
export interface AgreementProvider {
  owner_name: string;
  address: string;
  contact_number: string;
  email: string;
  courts: string;
  support_hours: string;
  gstin: string | null;
}

export interface AgreementInput {
  clinic: { name: string; address: string | null };
  provider: AgreementProvider;
  price: {
    period: 'monthly' | 'quarterly' | 'yearly';
    /** Each period, with add-ons and without the discount. */
    paise: number;
    discount_paise: number;
    discount_ends_on: string | null;
    setup_fee_paise: number;
    gst: 'none' | 'included' | 'extra';
    starts_on: string;
    trial_ends_on: string | null;
    fixed_months: number;
  };
  features: { id: string; name: string }[];
  /** A registered pharmacist signed details of some medicines, and they are loaded. */
  medicine_details_signed: boolean;
}

/** What each feature gives, in the clinic's words. Others show the name from the feature list. */
const FEATURE_WORDS: Readonly<Record<string, string>> = {
  'reception-queue': 'Front desk and queue tokens',
  billing: 'Clinic bills, cash and UPI, day closing',
  'fee-tally': 'Fees and day closing',
  'templates-formulary': 'Quick prescription templates',
  'vitals-panel': 'Vitals, such as weight and blood pressure',
  appointments: 'Appointments and online booking',
  'qr-checkin': 'QR self check-in, confirmed by the front desk',
  'tv-board': 'Waiting room TV',
  'followup-reminders': 'Follow-up list, with reminders sent by hand',
  'lab-lite': 'Lab orders, samples and results',
  'ambient-scribe': 'Voice prescription: Soma listens to the visit and writes a draft',
  'quick-dictate': 'Dictation: the doctor speaks and Soma writes a draft',
};
export const VOICE_FEATURES: readonly string[] = ['ambient-scribe', 'quick-dictate'];

const rupees = (paise: number) =>
  `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0 }).format(paise / 100)}`;
const MONTHS =
  'January February March April May June July August September October November December'.split(
    ' ',
  );
/** "2027-01-05" as "5 January 2027". */
export const dayWords = (iso: string): string => {
  const [y = '', m = '', d = ''] = iso.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? ''} ${y}`;
};
const EACH = { monthly: 'Each month', quarterly: 'Every three months', yearly: 'Each year' };
const oneLine = (text: string) => text.trim().replace(/\s*\n\s*/g, ', ');

/** `today` is the day in India, YYYY-MM-DD. */
export function composeAgreement(input: AgreementInput, today: string): AgreementDocument {
  const { clinic, price, medicine_details_signed: signed } = input;
  const provider = { ...input.provider, address: oneLine(input.provider.address) };
  const features = input.features.filter((f) => !isUnbuiltFeature(f.id) && f.id !== 'hello-dock');
  const voice = features.some((f) => VOICE_FEATURES.includes(f.id));
  const discount = price.discount_ends_on !== null && today <= price.discount_ends_on;
  const trial = price.trial_ends_on !== null && today <= price.trial_ends_on;
  const months = `${price.fixed_months} ${price.fixed_months === 1 ? 'month' : 'months'}`;

  const pay: [string, string][] = [
    [EACH[price.period], rupees(price.paise)],
    ...(discount && price.discount_ends_on
      ? ([
          [
            `${EACH[price.period]}, with your discount until ${dayWords(price.discount_ends_on)}`,
            rupees(price.paise - price.discount_paise),
          ],
        ] as [string, string][])
      : []),
    ['Setup, once', price.setup_fee_paise > 0 ? rupees(price.setup_fee_paise) : 'None'],
    [
      'GST',
      price.gst === 'extra'
        ? 'Extra, at the rate the law sets'
        : price.gst === 'included'
          ? 'Included'
          : provider.gstin
            ? 'Not charged'
            : 'Not charged. AnAtom is not registered for GST',
    ],
    ['Starts on', dayWords(price.starts_on)],
    ...(trial && price.trial_ends_on
      ? ([['Free until', dayWords(price.trial_ends_on)]] as [string, string][])
      : []),
    ['This price stays for', `${months} from the start date`],
  ];

  const first: AgreementPart[] = [
    {
      title: 'What you pay',
      blocks: [
        { rows: pay },
        {
          p: 'You pay before each period starts: by UPI or card on Razorpay’s page, from inside Soma, or in another way we agree. Agreeing here takes no money and does not start autopay.',
        },
      ],
    },
    {
      title: 'What you get',
      blocks: [
        {
          list: [
            'Patient records and history',
            'Typed prescriptions, printed or shared by hand on WhatsApp',
            ...features.map((f) => FEATURE_WORDS[f.id] ?? f.name),
          ],
        },
      ],
    },
    {
      title: 'Know this before you agree',
      blocks: [
        {
          list: [
            'No lawyer has reviewed this agreement. You may show it to your own adviser first.',
            'The doctor checks and decides on every medicine. No warning from Soma does not mean that a prescription is safe.',
            signed
              ? 'Some medicine checks work only for medicines whose details a registered pharmacist has signed: allergy by group (for example, a penicillin allergy with Augmentin), the highest daily dose, the legal schedule (H, H1 or X), and the same medicine under two salt names.'
              : 'Some medicine checks are not on yet, because no pharmacist has signed the medicine details. Soma does not check allergy by group (for example, a penicillin allergy with Augmentin), the highest daily dose, the legal schedule (H, H1 or X), or the same medicine under two salt names.',
            ...(voice
              ? [
                  'Voice features can mishear or miss things. The doctor must read the whole prescription before approving it.',
                ]
              : []),
            'The patients’ records are yours, not AnAtom’s. You can cancel at any time and take them with you.',
          ],
        },
      ],
    },
  ];

  const parts: AgreementPart[] = [
    {
      title: '1. Who this is between',
      blocks: [
        {
          p: `${brand.legalName} (“AnAtom”) is a sole proprietorship of ${provider.owner_name}, ${provider.address}, ${provider.gstin ? `GSTIN ${provider.gstin}` : 'not registered for GST'}. It provides Soma. Soma is a brand, not a separate company. A sole proprietorship is not legally separate from its owner, so the owner is the person bound by this agreement.`,
        },
        {
          p: `The Clinic is ${clinic.name}${clinic.address ? `, ${oneLine(clinic.address)}` : ''}. Its owner agrees for it. “You” means the Clinic.`,
        },
        {
          p: 'This agreement is made online. AnAtom agrees to it by offering it to you in Soma. You agree when you tick the box and press “I agree”. No paper or signature is needed. Soma keeps the whole text, your name, email address and clinic address, the time, and the internet address and browser you used, as proof for both of us.',
        },
        {
          p: `Contact AnAtom: ${provider.email}, ${provider.contact_number}. Support hours: ${provider.support_hours} (IST).`,
        },
      ],
    },
    {
      title: '2. What Soma is, and what it is not',
      blocks: [
        {
          p: 'Soma is clinic management and record-keeping software: front desk, records, prescription writing, billing and related tools. We do not offer it as a medical device.',
        },
        {
          list: [
            'It does not give medical advice, a diagnosis or treatment. The treating doctor makes every clinical decision.',
            'It is not an emergency service.',
            'Medicine warnings are fixed rules. They depend on what was entered and on a medicine list that may be incomplete.',
            'Soma warns when a recorded allergy is written as the same substance or brand as a medicine, and when the same substance is prescribed twice under one name. A doctor who passes a blocking warning must write a reason.',
            `${signed ? 'For medicines whose details no pharmacist has signed, Soma does not check' : 'Until a registered pharmacist signs the medicine details, Soma does not check'} allergy by group, the highest daily dose, the legal schedule, or the same medicine under two salt names. It shows “Not checked” for the first three, and no note for the fourth.`,
            'AnAtom can switch off a medicine warning, or the block on a missing dose, for your clinic. We tell you in writing first, and the doctor’s screen then names what is off. Patient consent before a recording can’t be switched off.',
          ],
        },
      ],
    },
    {
      title: '3. Before your first real patient',
      blocks: [
        { p: 'You make sure of these before you enter a real patient:' },
        {
          list: [
            'You practised a full clinic day with made-up patients, including printing on your letterhead.',
            'The doctor knows which medicine checks are not on, as section 2 says.',
            'Your staff know how to ask for consent, how a patient takes it back, and what to do when the internet fails.',
            'Each patient gets the privacy notice and agrees before health details are entered. A parent or guardian agrees for a child.',
          ],
        },
        { p: 'By using Soma for a real patient, you confirm that these are done.' },
      ],
    },
    {
      title: '4. Your part',
      blocks: [
        {
          steps: [
            'Let only registered medical practitioners approve prescriptions, with their correct registration details.',
            'Give patients the privacy notice, and get valid consent before any recording. Stop a recording if the patient takes consent back.',
            'Keep accurate records for as long as the law requires, and answer patients’ requests about their data.',
            'Give each person their own sign-in, keep it private, and remove staff who leave.',
            'Follow the laws for your practice, including those on prescribing, telemedicine and clinic registration.',
            'Keep a way to work, such as a paper pad, for when the internet or Soma fails.',
            'Tell AnAtom the same day about a wrong medicine, dose or patient match, a missed warning, or a recording without consent. AnAtom may switch a feature off at once while it looks into it.',
          ],
        },
        {
          p: 'Do not break the law, record people secretly, upload harmful code, test security without our written permission, open another clinic’s data, resell Soma, copy it to build a competitor, or enter false patient data in a live account.',
        },
      ],
    },
    {
      title: '5. Price and payment',
      blocks: [
        {
          steps: [
            'Your price, features and start date are at the top of this agreement. GST is extra if the law requires it.',
            'The price stays the same for the time shown there. After that we may change it from the next billing period, with at least 30 days’ written notice. You may cancel before it starts.',
            'More features, doctors or usage at a new price start only when you agree to them.',
            'If a payment is late, we remind you. After 15 days we may limit or stop access. We keep your records for you to download for at least 30 more days.',
          ],
        },
        { p: 'Cancelling and refunds:' },
        {
          list: [
            'First payment: full refund if you ask within 14 days of paying, except setup, training or custom work already done.',
            'Monthly billing: cancel at any time. Soma stays on to the end of the month you paid for. We do not refund part of a month.',
            'Longer billing periods: cancel at any time. We refund the full months you did not use.',
            'Our fault: if a paid feature cannot be used for more than 3 days in a row and we cannot fix it, you may cancel and get back what you did not use.',
            'A wrong or double charge is refunded in full.',
            `To cancel, write to ${provider.email} from the email address of your account. We confirm within 2 working days. A refund goes back the way you paid within 7 working days, and your bank may take longer.`,
          ],
        },
      ],
    },
    {
      title: '6. Autopay, if you choose it',
      blocks: [
        {
          list: [
            'Autopay is optional and separate from this agreement. It starts only when you approve it with your bank, card or UPI app, through Razorpay. We never ask for your PIN or one-time password and do not keep your card details.',
            'We never charge more than the most you approved. A higher maximum needs a new approval from you.',
            'Your bank or payment app must tell you at least 24 hours before each charge.',
            'If a charge fails, we tell you and may try again within your approval. We add no fee.',
            'You can stop autopay at any time in Soma or in your bank or payment app. That does not cancel this agreement or a bill that is already due.',
          ],
        },
      ],
    },
    {
      title: '7. Your patients’ data',
      blocks: [
        {
          p: 'You decide why and how patient data is used (you are the Data Fiduciary). AnAtom handles it only for you (as Data Processor) and does not own it. This section is the contract that section 8(2) of the Digital Personal Data Protection Act, 2023 asks for. It comes first if another section says something else about personal data.',
        },
        {
          p: 'It covers the patients, relatives who speak during a recorded visit, and your staff: names and contact details, health details, prescriptions, bills, consent answers and short-lived recordings, for as long as you use Soma and until deletion.',
        },
        { p: 'AnAtom will:' },
        {
          list: [
            'Use patient data only to run Soma for you, as this agreement and your settings in Soma say. If an instruction seems to break the law, we tell you.',
            'Never sell it, advertise with it, or train AI with it.',
            'Open the database itself only to fix a problem, restore a backup, or when you ask.',
            'Protect it with encryption, database rules that keep clinics apart, access by role, a second sign-in check for administrators, activity logs and encrypted backups.',
            'Keep databases, files and backups in India. Traffic may pass through servers outside India on its way.',
            'Tell you about a personal data breach within 24 hours of learning of it: what happened, whose data it is, and what is being done.',
            'Pass on a patient’s request within 2 working days, and help you answer it.',
            'Once a year, or after a breach, give you the information that shows we keep to this section. If that is not enough, you may check it yourself with 30 days’ notice, at your own cost and without seeing other clinics’ data.',
          ],
        },
        {
          p: 'You have a lawful reason for the data, give the notice, collect and keep the consent, and decide how long records are kept. You tell patients and the Data Protection Board about a breach, and AnAtom helps. Each of us makes our own reports to CERT-In.',
        },
      ],
    },
    ...(voice
      ? [
          {
            title: '8. Voice features and Google',
            blocks: [
              {
                list: [
                  'Voice features stay off until AnAtom switches them on for you. For real patients they need your tick in the separate box below, and they work only for a patient who agreed first.',
                  'Google Cloud then turns the recording into a draft. This may happen outside India. We use Google’s paid service, which does not train its AI on it.',
                  'Google’s automatic checks may flag a recording or its text. If that happens, Google’s authorised staff may review it, and Google may keep it for up to 90 days, possibly outside India. AnAtom may not be able to have that copy deleted sooner.',
                  'Soma deletes its own copy of the recording when the draft is ready or has failed, and by design within 5 minutes of the end of the visit. If that is ever missed, we delete it as soon as we find it and tell you.',
                  'The software writes down only what was said. A dose that nobody said stays empty and blocks approval, unless that block is switched off for your clinic as section 2 says.',
                  'You can take this permission back at any time by writing to us. We then switch the features off. What was already processed cannot be undone.',
                ],
              },
            ],
          },
        ]
      : []),
    {
      title: 'Companies that help run Soma',
      blocks: [
        {
          rows: [
            ['Google Cloud, Mumbai', 'Databases, files and backups'],
            ...(voice
              ? ([
                  ['Google Cloud, may be outside India', 'Voice drafts, only with your permission'],
                ] as [string, string][])
              : []),
            ['Cloudflare, worldwide network', 'Website and app traffic, which passes through'],
            ['Brevo', 'Sign-in codes and emails to staff. No patient data'],
            ['Razorpay', 'Your payments to AnAtom. No patient data'],
            ['Meta (WhatsApp)', 'Messages that your staff choose to send from their own WhatsApp'],
          ],
        },
        {
          p: 'You agree to these. AnAtom stays responsible for their work for you. We tell you 30 days before another company handles patient data, or as soon as we can in an emergency. If you object for a good reason and we cannot solve it, you may cancel and get back what you did not use. New processing outside India always needs your agreement.',
        },
      ],
    },
    {
      title: 'Service, support and our software',
      blocks: [
        {
          p: 'We provide Soma with reasonable skill and care, and announce planned maintenance where we can. We do not promise that it never stops. As far as the law allows, we give no other warranties.',
        },
        {
          p: 'We own Soma or have the right to use it. You may use it while this agreement runs, and may not pass that right on. If you send suggestions, we may use them without payment.',
        },
      ],
    },
    {
      title: 'Ending this agreement',
      blocks: [
        {
          list: [
            'You can cancel at any time.',
            'We may stop an account for a security risk, serious misuse or a breach of law, and tell you why where the law allows.',
            'Either of us may end this if the other seriously breaks it and does not put it right within 15 days of being told.',
            'You then have 30 days to download your records. After that we delete them, and backups run out within 30 more days, unless the law makes us keep something. If you ask, we confirm the deletion in writing.',
          ],
        },
      ],
    },
    {
      title: 'Who is responsible for what',
      blocks: [
        {
          p: 'As far as the law allows, neither of us is liable for indirect loss, and each side’s total liability in any 12 months is limited to the fees paid or due for those 12 months. This limit does not cover fraud, wilful misconduct, death or injury caused by negligence, your duty to pay, or anything the law does not let us limit.',
        },
        {
          p: 'You are responsible for claims from clinical decisions and from recording without valid consent. AnAtom is responsible for claims that Soma uses someone else’s intellectual property, except where you changed or misused it. Neither of us is liable for events beyond reasonable control.',
        },
      ],
    },
    {
      title: 'Keeping the price private',
      blocks: [
        {
          p: 'Your price, discounts and other deal terms are private. Neither of us publishes them or shares them with another clinic or a competitor. You may share them with staff, partners, advisers, banks and insurers who need them, and where the law asks for it. AnAtom may do the same, and may share them in confidence with a possible buyer of Soma. This lasts for 2 years after the agreement ends.',
        },
        {
          p: 'Nothing here stops an honest review, a report about safety or privacy, or a complaint to an authority. Please leave the price out of a public review.',
        },
      ],
    },
    {
      title: 'Changes',
      blocks: [
        {
          list: [
            'We may improve or adjust Soma at any time if that does not noticeably reduce what you ordered.',
            'We give at least 30 days’ written notice before we remove or noticeably reduce something you ordered, or change these terms in a way that affects your rights or duties. We may act faster if the law, security, patient safety or a supplier leaves no choice.',
            'If an important change makes things worse for you, you may cancel within 30 days of the notice and get back what you did not use.',
            'If you keep using Soma after the notice period, the change applies. A change that weakens the protection of patient data, uses it in a new way or allows new processing outside India always needs your agreement.',
            'Every version you agreed to stays in Soma for you to read.',
          ],
        },
      ],
    },
    {
      title: 'If Soma moves to another business',
      blocks: [
        {
          p: 'We may transfer this agreement with Soma to another business, for example after a sale or if AnAtom becomes a company. We tell you its name at least 30 days before. It must take on our duties to you, including your price for the rest of its time and the rules for patient data. If you do not want to move, you may cancel before the date, download your records and get back what you did not use. You may transfer your agreement only with our written consent, which we do not refuse without good reason if someone takes over your clinic.',
        },
      ],
    },
    {
      title: 'Law and disputes',
      blocks: [
        {
          p: `Indian law applies. We first try to settle a dispute by talking for 30 days. After that, the courts at ${provider.courts} decide. This does not take away any right the law gives you to go elsewhere.`,
        },
        {
          p: 'If one part of this agreement is invalid, the rest continues. This is the whole agreement between us about Soma, and it replaces earlier ones from the start date shown at the top. Notices go to the email address of your account and to AnAtom’s email address in section 1.',
        },
      ],
    },
  ];
  const terms = parts.map((part, i) => ({
    ...part,
    title: `${i + 1}. ${part.title.replace(/^\d+\. /, '')}`,
  }));

  return {
    version: AGREEMENT_VERSION,
    title: `Agreement between ${clinic.name} and ${brand.legalName} for Soma`,
    first,
    terms,
    statement: `I have read this agreement. I agree to it for ${clinic.name}, and I may decide this for the clinic.`,
    voice: voice
      ? 'I also allow voice features to use Google outside India, as section 8 says: Google’s staff may review a flagged recording, and Google may keep it for up to 90 days. You can leave this empty. Voice then stays off for real patients, and everything else works.'
      : null,
  };
}

const partText = ({ title, blocks }: AgreementPart): string =>
  [
    title.toUpperCase(),
    ...blocks.map((b) => {
      if ('p' in b) return b.p;
      if ('list' in b) return b.list.map((x) => `- ${x}`).join('\n');
      if ('steps' in b) return b.steps.map((x, i) => `${i + 1}. ${x}`).join('\n');
      return b.rows.map(([name, value]) => `${name}: ${value}`).join('\n');
    }),
  ].join('\n\n');

/** The whole agreement as plain words: what the fingerprint is taken of, and what is emailed. */
export const agreementText = (doc: AgreementDocument): string =>
  [
    `${doc.title}\nVersion ${doc.version}`,
    ...doc.first.map(partText),
    ...doc.terms.map(partText),
    `[ ] ${doc.statement}`,
    ...(doc.voice ? [`[ ] ${doc.voice}`] : []),
  ].join('\n\n\n');

/** SHA-256 of the plain words, so that anyone can work it out again from the emailed copy's text. */
export async function agreementFingerprint(doc: AgreementDocument): Promise<string> {
  const bytes = new TextEncoder().encode(agreementText(doc));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...hash].map((b) => b.toString(16).padStart(2, '0')).join('');
}
