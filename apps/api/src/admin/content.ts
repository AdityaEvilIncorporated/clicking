// Content store for editors (T-071): save a draft, publish it, bring back an earlier version.
// Super Admins and Editors read everything here and save drafts. Publishing and restoring change
// the live site, so they stay with a Super Admin; control migration 0015 holds the same rules.
import { withUser, type Tx } from '@clinic-os/db/client';
import { contentDrafts, contentVersions } from '@clinic-os/db/schema';
import { assertAdmin, assertSuperAdmin } from '@clinic-os/station/auth';
import {
  CONTENT_ITEMS,
  CONTENT_KEYS,
  CONTENT_LANGUAGES,
  ContentError,
  findItem,
  missingInLegal,
  parseContent,
  readStored,
  type ContentItem,
  type ContentLanguage,
  type ContentValue,
  type PageValue,
} from '@clinic-os/station/content';
import { and, desc, eq, sql } from 'drizzle-orm';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { writeAudit } from './audit';
import { fail, handleError, needControlDb, UuidSchema, type AdminRouter, type C } from './shared';

/** Room for a logo at its size limit, in base64. */
const MAX_BODY_BYTES = 400_000;

const LanguageSchema = z.enum(CONTENT_LANGUAGES);
const VersionSchema = z.coerce.number().int().min(1).max(1_000_000);
const DraftSchema = z.strictObject({
  lang: LanguageSchema,
  /** The draft this one replaces, null when there was none. Two editors cannot overwrite each other. */
  revision: UuidSchema.nullable(),
  value: z.unknown(),
});
/** `revision` is the draft that was previewed, so nothing else can go live by accident. */
const PublishSchema = z.strictObject({ lang: LanguageSchema, revision: UuidSchema });
const RestoreSchema = z.strictObject({ lang: LanguageSchema, version: z.number().int().min(1) });

class Refusal extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const changedMeanwhile = () =>
  new Refusal(409, 'CONTENT_CHANGED', 'Someone else changed this draft. Open it again.');

function handleContentError(c: C, err: unknown): Response {
  if (err instanceof Refusal) return fail(c, err.status, err.code, err.message);
  if (err instanceof ContentError) return fail(c, 400, 'INVALID_CONTENT', err.message);
  return handleError(c, err);
}

function itemOf(c: C, lang?: ContentLanguage): { key: string; item: ContentItem } {
  const key = c.req.param('key') ?? '';
  const item = findItem(key);
  if (!item) throw new Refusal(404, 'UNKNOWN_ITEM', 'There is no such text');
  if (lang && !item.languages.includes(lang)) {
    throw new Refusal(400, 'UNKNOWN_LANGUAGE', 'This item has no text in that language');
  }
  return { key, item };
}

/** What a legal text still needs before it may go live (T-062). Empty for everything else. */
const missingIn = (item: ContentItem, value: ContentValue | null): string[] =>
  item.kind === 'legal' && value ? missingInLegal(value as PageValue) : [];

function assertReady(item: ContentItem, value: ContentValue): void {
  const missing = missingIn(item, value);
  if (missing.length > 0) {
    throw new Refusal(400, 'NOT_READY', `Fill these in before publishing: ${missing.join('; ')}`);
  }
}

const bodyOf = (c: C) => c.req.json().catch(() => ({}));

const draftOf = (key: string, lang: ContentLanguage) =>
  and(eq(contentDrafts.key, key), eq(contentDrafts.lang, lang));
const versionsOf = (key: string, lang: ContentLanguage) =>
  and(eq(contentVersions.key, key), eq(contentVersions.lang, lang));

/** Makes a value live as the next version. The same text is published one at a time. */
async function publish(
  tx: Tx,
  actorId: string,
  at: { key: string; lang: ContentLanguage; restoredFrom?: number },
  pick: (liveVersion: number | null) => Promise<object>,
): Promise<number> {
  const { key, lang, restoredFrom } = at;
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`content:${key}:${lang}`}, 0))`,
  );
  const [live] = await tx
    .select({ version: contentVersions.version })
    .from(contentVersions)
    .where(versionsOf(key, lang))
    .orderBy(desc(contentVersions.version))
    .limit(1);
  const value = await pick(live?.version ?? null);
  const version = (live?.version ?? 0) + 1;
  await tx.execute(sql`
    INSERT INTO content_versions (key, lang, version, value, restored_from, published_by)
    VALUES (${key}, ${lang}, ${version}, ${JSON.stringify(value)}::jsonb,
            ${restoredFrom ?? null}, ${actorId})`);
  await writeAudit(tx, {
    actorId,
    action: restoredFrom ? 'content.restored' : 'content.published',
    target: `content:${key}:${lang}`,
    before: live ? { version: live.version } : null,
    after: { version, ...(restoredFrom ? { same_as_version: restoredFrom } : {}) },
  });
  return version;
}

export function registerContentRoutes(r: AdminRouter): void {
  r.get('/api/admin/content', async (c) => {
    try {
      const { userId, level } = assertAdmin(c.get('session') ?? null, 'content.draft');
      const { drafts, live } = await withUser(needControlDb(c), { userId }, async (tx) => ({
        drafts: await tx
          .select({
            key: contentDrafts.key,
            lang: contentDrafts.lang,
            updated_at: contentDrafts.updated_at,
          })
          .from(contentDrafts),
        live: await tx
          .selectDistinctOn([contentVersions.key, contentVersions.lang], {
            key: contentVersions.key,
            lang: contentVersions.lang,
            version: contentVersions.version,
            published_at: contentVersions.published_at,
          })
          .from(contentVersions)
          .orderBy(contentVersions.key, contentVersions.lang, desc(contentVersions.version)),
      }));
      const items = CONTENT_KEYS.map((key) => {
        const { kind, label, max, languages } = CONTENT_ITEMS[key] as ContentItem;
        return {
          key,
          kind,
          label,
          max,
          languages: languages.map((lang) => {
            const same = (row: { key: string; lang: string }) =>
              row.key === key && row.lang === lang;
            const published = live.find(same);
            return {
              lang,
              draft_saved_at: drafts.find(same)?.updated_at ?? null,
              version: published?.version ?? null,
              published_at: published?.published_at ?? null,
            };
          }),
        };
      });
      return c.json({ ok: true, can_publish: level === 'super_admin', items });
    } catch (err) {
      return handleContentError(c, err);
    }
  });

  // The draft to preview, the live version and the list of versions. `?version=` shows an old one.
  r.get('/api/admin/content/:key', async (c) => {
    try {
      const { userId, level } = assertAdmin(c.get('session') ?? null, 'content.draft');
      const lang = LanguageSchema.parse(c.req.query('lang') ?? 'en');
      const asked = c.req.query('version');
      const wanted = asked === undefined ? null : VersionSchema.parse(asked);
      const { key, item } = itemOf(c, lang);
      const found = await withUser(needControlDb(c), { userId }, async (tx) => {
        const [draft] = await tx
          .select({
            value: contentDrafts.value,
            revision: contentDrafts.revision,
            updated_at: contentDrafts.updated_at,
          })
          .from(contentDrafts)
          .where(draftOf(key, lang));
        const versions = await tx
          .select({
            version: contentVersions.version,
            published_at: contentVersions.published_at,
            restored_from: contentVersions.restored_from,
          })
          .from(contentVersions)
          .where(versionsOf(key, lang))
          .orderBy(desc(contentVersions.version));
        const shown = wanted ?? versions[0]?.version;
        const [version] = shown
          ? await tx
              .select({
                version: contentVersions.version,
                published_at: contentVersions.published_at,
                value: contentVersions.value,
              })
              .from(contentVersions)
              .where(and(versionsOf(key, lang), eq(contentVersions.version, shown)))
          : [];
        return { draft: draft ?? null, version: version ?? null, versions };
      });
      if (wanted && !found.version) return fail(c, 404, 'NOT_FOUND', 'Not found');
      const { kind, label, max, fallback } = item;
      return c.json({
        ok: true,
        can_publish: level === 'super_admin',
        key,
        lang,
        kind,
        label,
        max,
        built_in: fallback,
        missing: missingIn(item, found.draft ? readStored(item, found.draft.value) : null),
        ...found,
      });
    } catch (err) {
      return handleContentError(c, err);
    }
  });

  r.put(
    '/api/admin/content/:key/draft',
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) =>
        c.json({ ok: false, code: 'FILE_TOO_LARGE', error: 'This is too large' }, 413),
    }),
    async (c) => {
      try {
        const { userId } = assertAdmin(c.get('session') ?? null, 'content.draft');
        const input = DraftSchema.parse(await bodyOf(c));
        const { lang } = input;
        const { key, item } = itemOf(c, lang);
        const { value, removed } = parseContent(item, input.value);
        const next = {
          value,
          revision: crypto.randomUUID(),
          updated_by: userId,
          updated_at: sql`now()`,
        };
        await withUser(needControlDb(c), { userId }, async (tx) => {
          const saved = input.revision
            ? await tx
                .update(contentDrafts)
                .set(next)
                .where(and(draftOf(key, lang), eq(contentDrafts.revision, input.revision)))
                .returning({ key: contentDrafts.key })
            : await tx
                .insert(contentDrafts)
                .values({ key, lang, ...next })
                .onConflictDoNothing()
                .returning({ key: contentDrafts.key });
          if (saved.length === 0) throw changedMeanwhile();
          await writeAudit(tx, {
            actorId: userId,
            action: 'content.draft_saved',
            target: `content:${key}:${lang}`,
            before: input.revision ? { draft: input.revision } : null,
            after: { draft: next.revision },
          });
        });
        return c.json({
          ok: true,
          revision: next.revision,
          value,
          removed,
          missing: missingIn(item, value),
        });
      } catch (err) {
        return handleContentError(c, err);
      }
    },
  );

  r.post('/api/admin/content/:key/publish', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const { lang, revision } = PublishSchema.parse(await bodyOf(c));
      const { key, item } = itemOf(c, lang);
      const version = await withUser(needControlDb(c), { userId }, (tx) =>
        publish(tx, userId, { key, lang }, async () => {
          // Deleting it here means a draft saved a moment later starts from the live text.
          const [draft] = await tx
            .delete(contentDrafts)
            .where(and(draftOf(key, lang), eq(contentDrafts.revision, revision)))
            .returning({ value: contentDrafts.value });
          if (!draft) throw changedMeanwhile();
          const value = readStored(item, draft.value);
          if (!value) throw new ContentError('This draft no longer fits. Save it again first.');
          assertReady(item, value);
          return value;
        }),
      );
      return c.json({ ok: true, version });
    } catch (err) {
      return handleContentError(c, err);
    }
  });

  // Copies the old version to a new one, so the history stays complete. A draft is left alone.
  r.post('/api/admin/content/:key/restore', async (c) => {
    try {
      const { userId } = assertSuperAdmin(c.get('session') ?? null);
      const { lang, version: from } = RestoreSchema.parse(await bodyOf(c));
      const { key, item } = itemOf(c, lang);
      const version = await withUser(needControlDb(c), { userId }, (tx) =>
        publish(tx, userId, { key, lang, restoredFrom: from }, async (live) => {
          if (from === live) throw new Refusal(409, 'ALREADY_LIVE', 'This version is already live');
          const [old] = await tx
            .select({ value: contentVersions.value })
            .from(contentVersions)
            .where(and(versionsOf(key, lang), eq(contentVersions.version, from)));
          if (!old) throw new Refusal(404, 'NOT_FOUND', 'Not found');
          const value = readStored(item, old.value);
          if (!value) throw new ContentError('This old version no longer fits the site.');
          assertReady(item, value);
          return value;
        }),
      );
      return c.json({ ok: true, version });
    } catch (err) {
      return handleContentError(c, err);
    }
  });
}
