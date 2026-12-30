// What the home page says until something else is published, and when the API cannot be reached.
// The same words are the built-in texts of the content store (packages/station/src/content/items.ts);
// builtIn.test.ts holds the two together.

export const BUILT_IN_TEXT = {
  'site.search_title': 'Soma by AnAtom — clinic management and records',
  'site.search_description':
    'Soma is clinic management and record-keeping software for small clinics.',
  'home.headline': 'One token. The whole visit.',
  'home.intro':
    'Soma runs your front desk, records, prescriptions and bills. Clinic management and record keeping for small clinics.',
  'home.button': 'Book a demo',
  'demo.headline': 'Contact us',
  'demo.intro':
    'Tell us about your clinic and we will reach out shortly. Do not add patient details.',
  'brand.company_name': 'AnAtom',
} as const;

export type Row = readonly [string, string];

/* Only what works today is named here (T-106). No prices (D-043, docs/DESIGN.md). */
export const FEATURES = {
  title: 'What Soma does',
  rows: [
    [
      'Front desk and tokens',
      'Give a token, take QR check-ins, call the next patient and show it on the waiting room TV.',
    ],
    ['Appointments', 'Patients book a time online.'],
    ['Patient records', 'Visits and vitals for each patient, in one place.'],
    ['Prescriptions', 'Write, approve, print on your letterhead and send the link on WhatsApp.'],
    ['Billing', 'GST bills, cash and UPI, refunds and day closing.'],
  ] satisfies Row[],
};

export const PATIENT_DATA = {
  title: 'Patient data',
  rows: [
    ['Records stay in India', 'They are stored in Mumbai.'],
    ['The doctor approves', 'No prescription is printed or sent without the doctor’s approval.'],
  ] satisfies Row[],
};

export const PRICING = {
  title: 'Contact us for pricing',
  text: 'Each clinic gets a price for the features it uses.',
};
