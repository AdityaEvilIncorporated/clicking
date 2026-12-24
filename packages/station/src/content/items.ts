// Every text, page and picture that can be edited without a developer (T-071). Only what is listed
// here can be saved, in the shape its kind sets.
//
// The built-in texts are what a visitor sees before anything is published, and when the store
// cannot be reached. They must stay true without anyone looking after them: no price, no promise
// about hosting or AI, and Soma is clinic management and record-keeping software (D-034, D-043).
import { z } from 'zod';
import { ContentError } from './errors';
import { IMAGE_TYPES, MAX_IMAGE_BYTES, readImage, type StoredImage } from './image';
import { plainText, richText, type RichText } from './rich-text';

export const CONTENT_LANGUAGES = ['en', 'hi'] as const;
export type ContentLanguage = (typeof CONTENT_LANGUAGES)[number];

export const CONTENT_KINDS = ['text', 'page', 'legal', 'image'] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];

export interface TextValue {
  text: string;
}
export interface PageValue {
  title: string;
  body: RichText;
}
export type ContentValue = TextValue | PageValue | StoredImage;

export interface ContentItem {
  kind: ContentKind;
  /** Name in the admin. */
  label: string;
  /** The first one is shown when the visitor's language is not published. */
  languages: readonly ContentLanguage[];
  /** Characters. For a page, of its body. For a picture, bytes. */
  max: number;
  /** null = the site shows nothing, or its own logo. */
  fallback: ContentValue | null;
  /** What a saved value looks like. */
  schema: z.ZodType<ContentValue>;
}

const text = (
  label: string,
  max: number,
  fallback: string | null,
  opts: { languages?: readonly ContentLanguage[]; format?: z.ZodType<string, string> } = {},
): ContentItem => ({
  kind: 'text',
  label,
  languages: opts.languages ?? CONTENT_LANGUAGES,
  max,
  fallback: fallback === null ? null : { text: fallback },
  schema: z.strictObject({
    text: opts.format ? plainText(max).pipe(opts.format) : plainText(max),
  }),
});

const paragraphs = (...lines: string[]): RichText =>
  lines.map((line) => ({ type: 'paragraph', content: [{ text: line }] }));

const longText = (
  kind: 'page' | 'legal',
  max: number,
  label: string,
  body: RichText,
): ContentItem => ({
  kind,
  label,
  languages: CONTENT_LANGUAGES,
  max,
  fallback: { title: label, body },
  schema: z.strictObject({ title: plainText(90), body: richText(max) }),
});

const page = (label: string, ...lines: string[]) =>
  longText('page', 30_000, label, paragraphs(...lines));

/** A legal page never has built-in legal text: only a published version counts. */
const legal = (label: string) =>
  longText(
    'legal',
    60_000,
    label,
    paragraphs('This page is not available right now. Please come back later.'),
  );

const image = (label: string): ContentItem => ({
  kind: 'image',
  label,
  languages: ['en'],
  max: MAX_IMAGE_BYTES,
  fallback: null,
  schema: z.strictObject({
    type: z.enum(IMAGE_TYPES),
    width: z.number().positive(),
    height: z.number().positive(),
    data: z.base64().min(1),
  }),
});

const ENGLISH = ['en'] as const;
const phone = z.string().regex(/^\+?[\d ()-]{8,20}$/, 'Write a phone number');

export const CONTENT_ITEMS = {
  'brand.product_name': text('Product name', 40, 'Soma', { languages: ENGLISH }),
  'brand.company_name': text('Company name', 80, 'AnAtom', { languages: ENGLISH }),
  'brand.logo_light': image('Logo on a light background'),
  'brand.logo_dark': image('Logo on a dark background'),

  'site.search_title': text('Title in search results', 70, 'Soma: clinic management software'),
  'site.search_description': text(
    'Description in search results',
    160,
    'Clinic management and record-keeping software for clinics with 1 to 5 doctors.',
  ),
  'home.headline': text('Home headline', 90, 'Your queue, records and fees in one place'),
  'home.intro': text(
    'Home text under the headline',
    240,
    'Soma is clinic management and record-keeping software for clinics with 1 to 5 doctors.',
  ),
  'home.button': text('Home button', 30, 'Request a demo'),
  'home.small_text': text('Home small text', 120, 'Taking early access requests.'),
  'home.closing_headline': text('Home closing headline', 90, 'See a sample visit'),
  'footer.line': text('Line under the logo', 120, 'Clinic management software. Soma by AnAtom.'),
  'demo.headline': text('Demo page headline', 90, 'Request a demo'),
  'demo.intro': text(
    'Demo page text',
    240,
    'Tell us about your clinic and we will arrange a time. Please do not send patient details.',
  ),

  'contact.email': text('Support email', 254, null, {
    languages: ENGLISH,
    format: z.email('Write an email address'),
  }),
  'contact.phone': text('Phone or WhatsApp number', 20, null, {
    languages: ENGLISH,
    format: phone,
  }),
  'contact.address': text('Business address', 240, null, { languages: ENGLISH }),
  'contact.hours': text('Support hours', 80, null),

  'page.home_sections': page(
    'Home sections',
    'Reception and the doctor see the same queue. Past visits are in one search. Fees are added up at the end of the day.',
  ),
  'page.features': page('Features', 'Contact us to see what Soma does in a clinic.'),
  'page.pricing': page(
    'Contact us for pricing',
    'Every clinic is set up differently, so we quote for the parts you will use.',
  ),
  'page.security': page('Security', 'Contact us with any question about security.'),
  'page.about': page('About', 'Soma is made by AnAtom for clinics with 1 to 5 doctors.'),
  'page.faq': page('Questions', 'Contact us with any question about Soma.'),

  'legal.privacy': legal('Privacy policy'),
  'legal.terms': legal('Terms of service'),
  'legal.data_processing': legal('Data processing agreement'),
  'legal.recording_consent': legal('Recording and WhatsApp consent'),
  'legal.refunds': legal('Cancellation and refund policy'),
  'legal.cookies': legal('Cookie notice'),
  'legal.grievance': legal('Grievance redressal'),
  'legal.subprocessors': legal('Sub-processors'),
} as const satisfies Record<string, ContentItem>;

export type ContentKey = keyof typeof CONTENT_ITEMS;
export const CONTENT_KEYS = Object.keys(CONTENT_ITEMS) as ContentKey[];

export function findItem(key: string): ContentItem | null {
  return Object.hasOwn(CONTENT_ITEMS, key) ? CONTENT_ITEMS[key as ContentKey] : null;
}

const UploadSchema = z.strictObject({ data: z.string().min(1, 'Choose a file') });

function check<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  // Zod's own words name types and keys; ours are written for the editor.
  const ours = issue && ['custom', 'too_big', 'too_small', 'invalid_format'].includes(issue.code);
  throw new ContentError(ours ? issue.message : 'This content does not have the right shape');
}

/** Checks what an editor sent and returns what may be stored. Throws ContentError. */
export function parseContent(
  item: ContentItem,
  input: unknown,
): { value: ContentValue; removed: string[] } {
  if (item.kind !== 'image') return { value: check(item.schema, input), removed: [] };
  const { image: value, removed } = readImage(check(UploadSchema, input).data);
  return { value, removed };
}

/** A value from the database, or null when it no longer fits the item. */
export function readStored(item: ContentItem, value: unknown): ContentValue | null {
  const result = item.schema.safeParse(value);
  return result.success ? result.data : null;
}
