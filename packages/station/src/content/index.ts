// Content store (T-071): what can be edited, the checks on it, and what the public site may see.
// The rows live in control migration 0015; the routes are apps/api/src/content-routes.ts (public)
// and apps/api/src/admin/content.ts (editors).
export { ContentError } from './errors';
export { missingInLegal } from './legal-check';
export { fromBase64, IMAGE_TYPES, MAX_IMAGE_BYTES, type StoredImage } from './image';
export {
  CONTENT_ITEMS,
  CONTENT_KEYS,
  CONTENT_KINDS,
  CONTENT_LANGUAGES,
  findItem,
  parseContent,
  readStored,
  type ContentItem,
  type ContentKey,
  type ContentKind,
  type ContentLanguage,
  type ContentValue,
  type PageValue,
  type TextValue,
} from './items';
export {
  createPublishedReader,
  findPublished,
  PAGE_KEYS,
  pickPublished,
  TEXT_KEYS,
  type LoadPublished,
  type PublishedContent,
  type PublishedReaderOptions,
  type PublishedRow,
} from './published';
export type { Block, RichText, Span } from './rich-text';
