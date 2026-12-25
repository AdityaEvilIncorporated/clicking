// Public content (T-071): the published texts, pages and logos of the site. No sign-in, no patient
// or clinic data, and no way to reach a draft: the only query is `app.published_content` (control
// 0015), which reads published versions. When the database is down the built-in texts are sent.
import {
  CONTENT_ITEMS,
  CONTENT_LANGUAGES,
  createPublishedReader,
  findItem,
  findPublished,
  fromBase64,
  PAGE_KEYS,
  pickPublished,
  TEXT_KEYS,
  type ContentKey,
  type ContentLanguage,
  type LoadPublished,
  type PublishedReaderOptions,
  type PublishedRow,
} from '@clinic-os/station/content';
import { sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { withRequestDb, type WaitUntil } from './db';
import type { Env } from './env';

export interface PublicContentRouteOptions {
  /** Default: the Worker's CONTROL_DATABASE_URL. */
  controlUrl?: string | undefined;
  /** Tests replace the database with this. */
  load?: LoadPublished;
  reader?: PublishedReaderOptions;
  /** Default: the Worker's DEFAULT_PATIENT_DATABASE_URL. */
  patientUrl?: string | undefined;
  /** Release of the medicine list in use, or null. Tests replace the database with this. */
  loadRelease?: () => Promise<string | null>;
}

type C = Context<{ Bindings: Env }>;

/** Browsers keep an answer for a minute, and show the old one while they fetch the next. */
const CACHE = 'public, max-age=60, stale-while-revalidate=300';
/** Built-in or older texts, sent while the store is down. */
const CACHE_WHILE_DOWN = 'public, max-age=10';

function waitUntilOf(c: C): WaitUntil | undefined {
  try {
    return c.executionCtx;
  } catch {
    return undefined;
  }
}

function languageOf(c: C): ContentLanguage | null {
  const asked = c.req.query('lang') ?? 'en';
  return CONTENT_LANGUAGES.find((lang) => lang === asked) ?? null;
}

const badLanguage = (c: C) =>
  c.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Unknown language' }, 400);
const notFound = (c: C) => c.json({ ok: false, code: 'NOT_FOUND', error: 'Not found' }, 404);

/** The address changes with every published version, so browsers may keep the picture for good. */
function imageFacts(key: ContentKey, row: PublishedRow | null) {
  const value = row?.value as { type?: unknown; width?: unknown; height?: unknown } | undefined;
  if (!row || !value) return null;
  const { type, width, height } = value;
  return { url: `/api/public/content/${key}/image?v=${row.version}`, type, width, height };
}

export function registerPublicContentRoutes<E extends { Bindings: Env }>(
  app: Hono<E>,
  opts: PublicContentRouteOptions = {},
): void {
  const r = app as unknown as Hono<{ Bindings: Env }>;
  const readPublished = createPublishedReader(opts.reader);

  const read = (c: C, key: ContentKey | null) =>
    readPublished(
      key,
      opts.load ??
        ((wanted) =>
          withRequestDb(
            opts.controlUrl ?? c.env?.CONTROL_DATABASE_URL,
            waitUntilOf(c),
            async ({ db }) => {
              const rows = await db.execute<PublishedRow & Record<string, unknown>>(
                sql`SELECT key, lang, version, published_at, value
                      FROM app.published_content(${wanted}::text)`,
              );
              return rows.map(({ key: k, lang, version, published_at, value }) => ({
                key: k,
                lang,
                version,
                published_at: new Date(published_at).toISOString(),
                value,
              }));
            },
          )),
    );

  // For the credit line that the licence of the medicine list asks for (T-140). The one thing read
  // from the patient database is this release name, through a function that returns nothing else.
  let release: { value: string | null; until: number } | null = null;
  r.get('/api/public/medicine-list', async (c) => {
    try {
      if (release === null || release.until < Date.now()) {
        const load =
          opts.loadRelease ??
          (() =>
            withRequestDb(
              opts.patientUrl ?? c.env?.DEFAULT_PATIENT_DATABASE_URL,
              waitUntilOf(c),
              async ({ db }) => {
                const [row] = await db.execute<{ release: string | null }>(
                  sql`SELECT app.medicine_list_release() AS release`,
                );
                return row?.release ?? null;
              },
            ));
        release = { value: await load(), until: Date.now() + 60_000 };
      }
      c.header('cache-control', CACHE);
      return c.json({ ok: true, release: release.value });
    } catch {
      // Not known now. Saying "no list" would drop a credit line that is owed.
      c.header('cache-control', 'no-store');
      return c.json({ ok: false, code: 'NOT_AVAILABLE', error: 'Not available' }, 503);
    }
  });

  // Every short text and logo, and a list of the pages without their bodies.
  r.get('/api/public/content', async (c) => {
    const lang = languageOf(c);
    if (!lang) return badLanguage(c);
    const { rows, live } = await read(c, null);
    const items = Object.fromEntries(
      TEXT_KEYS.map((key) => {
        if (CONTENT_ITEMS[key].kind !== 'image') return [key, pickPublished(key, lang, rows)];
        const row = findPublished(key, lang, rows);
        const facts = { version: row?.version ?? null, published_at: row?.published_at ?? null };
        return [key, { value: imageFacts(key, row), lang: row?.lang ?? 'en', ...facts }];
      }),
    );
    const pages = PAGE_KEYS.map((key) => {
      const row = findPublished(key, lang, rows);
      const title = (row?.value as { title?: string } | undefined)?.title;
      return {
        key,
        title: title ?? (CONTENT_ITEMS[key].fallback as { title: string }).title,
        lang: row?.lang ?? 'en',
        version: row?.version ?? null,
        published_at: row?.published_at ?? null,
      };
    });
    c.header('cache-control', live ? CACHE : CACHE_WHILE_DOWN);
    return c.json({ ok: true, lang, items, pages });
  });

  // One text or page in full. `version` null means the built-in text: nothing is published yet.
  r.get('/api/public/content/:key', async (c) => {
    const lang = languageOf(c);
    if (!lang) return badLanguage(c);
    const key = c.req.param('key') as ContentKey;
    const item = findItem(key);
    if (!item || item.kind === 'image') return notFound(c);
    const { rows, live } = await read(c, key);
    c.header('cache-control', live ? CACHE : CACHE_WHILE_DOWN);
    return c.json({ ok: true, key, ...pickPublished(key, lang, rows) });
  });

  r.get('/api/public/content/:key/image', async (c) => {
    const key = c.req.param('key') as ContentKey;
    if (findItem(key)?.kind !== 'image') return notFound(c);
    const { rows, live } = await read(c, key);
    const { value, version } = pickPublished(key, 'en', rows);
    if (!value || !('data' in value)) {
      if (!live) c.header('cache-control', 'no-store');
      return notFound(c);
    }
    const isThisVersion = c.req.query('v') === String(version);
    return c.body(fromBase64(value.data), 200, {
      'content-type': value.type,
      'x-content-type-options': 'nosniff',
      // Opened as a page of its own, the picture still cannot load or run anything.
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': isThisVersion ? 'public, max-age=31536000, immutable' : CACHE,
    });
  });
}
