// Text rules of the content store (T-071). Rich text is a list of plain blocks, never HTML, so a
// page can only hold headings, paragraphs, lists, bold and links.
import { z } from 'zod';

/** An opening, closing, comment or processing tag. "a < b" and "<3" are ordinary text. */
const HTML = /<[a-z/!?]/i;
/** Control characters, broken characters and marks that reverse the reading direction. */
const HIDDEN = /[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u;

/** One line of plain text. */
export const plainText = (max: number) =>
  z
    .string()
    .trim()
    .min(1, 'Write something first')
    .max(max, `Use at most ${max} characters`)
    .refine((s) => !HTML.test(s), 'HTML is not allowed')
    .refine((s) => !HIDDEN.test(s), 'Remove line breaks and hidden characters');

/** `https:`, `mailto:` and `tel:` only. */
export function isAllowedLink(href: string): boolean {
  if (/[\s<>"'`\\]/.test(href) || HIDDEN.test(href)) return false;
  if (/^mailto:[^@?]+@[^@?]+(\?.*)?$/i.test(href)) return true;
  if (/^tel:\+?[\d().-]{3,20}$/i.test(href)) return true;
  if (!/^https:\/\//i.test(href) || !URL.canParse(href)) return false;
  const { username, password } = new URL(href);
  return username === '' && password === '';
}

const LinkSchema = z
  .string()
  .max(500)
  .refine(isAllowedLink, 'Links must start with https:, mailto: or tel:');

const SpanSchema = z.strictObject({
  // Not trimmed: the space between two spans belongs to one of them.
  text: z
    .string()
    .min(1)
    .max(5_000)
    .refine((s) => !HTML.test(s), 'HTML is not allowed')
    .refine((s) => !HIDDEN.test(s), 'Remove line breaks and hidden characters'),
  bold: z.literal(true).optional(),
  href: LinkSchema.optional(),
});
const LineSchema = z.array(SpanSchema).min(1).max(100);

const BlockSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('heading'),
    level: z.union([z.literal(2), z.literal(3)]),
    text: plainText(200),
  }),
  z.strictObject({ type: z.literal('paragraph'), content: LineSchema }),
  z.strictObject({
    type: z.literal('list'),
    ordered: z.boolean(),
    items: z.array(LineSchema).min(1).max(100),
  }),
]);

export type Span = z.infer<typeof SpanSchema>;
export type Block = z.infer<typeof BlockSchema>;
export type RichText = Block[];

const lengthOf = (blocks: RichText): number =>
  blocks.reduce((sum, b) => {
    if (b.type === 'heading') return sum + b.text.length;
    const spans = b.type === 'list' ? b.items.flat() : b.content;
    return sum + spans.reduce((n, s) => n + s.text.length, 0);
  }, 0);

export const richText = (max: number) =>
  z
    .array(BlockSchema)
    .min(1, 'Write something first')
    .max(400, 'Use at most 400 blocks')
    .refine((blocks) => lengthOf(blocks) <= max, `Use at most ${max} characters`);
