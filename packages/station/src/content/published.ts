// What the public site may see (T-071): published versions, or the built-in texts.
import {
  CONTENT_ITEMS,
  CONTENT_KEYS,
  readStored,
  type ContentItem,
  type ContentKey,
  type ContentLanguage,
  type ContentValue,
} from './items';

/** One row of `app.published_content` (control 0015). */
export interface PublishedRow {
  key: string;
  lang: string;
  version: number;
  published_at: string;
  value: unknown;
}

export interface PublishedContent {
  value: ContentValue | null;
  /** The language of `value`: the first one of the item when the asked one is not published. */
  lang: ContentLanguage;
  /** null = the built-in text. */
  version: number | null;
  published_at: string | null;
}

/** The published row to show, in the asked language or else in the item's first one. */
export function findPublished(
  key: ContentKey,
  asked: ContentLanguage,
  rows: readonly PublishedRow[] | null,
): PublishedRow | null {
  const find = (lang: string) => rows?.find((r) => r.key === key && r.lang === lang);
  return find(asked) ?? find(firstLanguage(key)) ?? null;
}

const firstLanguage = (key: ContentKey): ContentLanguage => CONTENT_ITEMS[key].languages[0] ?? 'en';

/** `rows` is null when the store could not be read. */
export function pickPublished(
  key: ContentKey,
  asked: ContentLanguage,
  rows: readonly PublishedRow[] | null,
): PublishedContent {
  const item: ContentItem = CONTENT_ITEMS[key];
  const row = findPublished(key, asked, rows);
  const value = row && readStored(item, row.value);
  if (row && value) {
    const lang = row.lang === asked ? asked : firstLanguage(key);
    return { value, lang, version: row.version, published_at: row.published_at };
  }
  return { value: item.fallback, lang: firstLanguage(key), version: null, published_at: null };
}

export interface PublishedReaderOptions {
  /** How long an answer is reused. */
  ttlMs?: number;
  /** How long a visitor waits for the store. */
  timeoutMs?: number;
  /** How long to leave the store alone after it failed. */
  retryMs?: number;
  now?: () => number;
}

export type LoadPublished = (key: ContentKey | null) => Promise<PublishedRow[]>;

/**
 * Keeps published rows in memory, so most visits need no database query. When the store fails it
 * answers with the last rows it saw, else null. Only rows are shared between requests, never a
 * connection or a promise: Workers do not allow that.
 */
export function createPublishedReader(opts: PublishedReaderOptions = {}) {
  const { ttlMs = 60_000, timeoutMs = 2_500, retryMs = 10_000, now = Date.now } = opts;
  const seen = new Map<ContentKey | null, { rows: PublishedRow[]; at: number }>();
  let failedAt = -Infinity;

  /** `key` null = the short values of every item. `live` is false when the store failed. */
  return async function read(
    key: ContentKey | null,
    load: LoadPublished,
  ): Promise<{ rows: PublishedRow[] | null; live: boolean }> {
    const last = seen.get(key);
    if (last && now() - last.at < ttlMs) return { rows: last.rows, live: true };
    if (now() - failedAt >= retryMs) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const rows = await Promise.race([
          load(key),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('content store timed out')), timeoutMs);
          }),
        ]);
        seen.set(key, { rows, at: now() });
        return { rows, live: true };
      } catch {
        failedAt = now();
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }
    return { rows: last?.rows ?? null, live: false };
  };
}

export const TEXT_KEYS = CONTENT_KEYS.filter((key) =>
  ['text', 'image'].includes(CONTENT_ITEMS[key].kind),
);
export const PAGE_KEYS = CONTENT_KEYS.filter((key) => !TEXT_KEYS.includes(key));
