import { randomUUID } from 'node:crypto';
import {
  asRole,
  attempt,
  buildWorld,
  CONTROL_APP_URL,
  DEV_CLINIC_DB_ENCRYPTION_KEY,
  openStack,
  PATIENT_APP_URL,
} from '@clinic-os/db/testing';
import type { DockEnv } from '@clinic-os/dock-sdk/server';
import type { AdminLevel, AuthenticatedContext } from '@clinic-os/station/auth';
import { CONTENT_KEYS, findItem, readStored, type StoredImage } from '@clinic-os/station/content';
import type { MiddlewareHandler } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../index';

/*
 * T-071 on the real control database. The sign-in itself, the levels on every route and "no change
 * without a history row" are covered by access.db.test.ts; here a header names who is calling.
 */

const s = openStack();
const people: Record<AdminLevel, string> = {
  super_admin: randomUUID(),
  editor: randomUUID(),
  support: randomUUID(),
};
const sessionOf = (level: AdminLevel): AuthenticatedContext => ({
  user: {
    id: people[level],
    email: 'made-up@example.test',
    full_name: 'Test Person',
    is_super_admin: level === 'super_admin',
    two_factor_enabled: true,
    admin_level: level,
  },
  memberships: [],
  activeClinicId: null,
  activeRole: null,
  totp_verified_at: new Date().toISOString(),
});
const signInByHeader: MiddlewareHandler<{ Variables: { session: AuthenticatedContext } }> = async (
  c,
  next,
) => {
  const level = c.req.header('x-test-level') as AdminLevel | undefined;
  if (level) c.set('session', sessionOf(level));
  await next();
};

const app = createApp({
  databases: {
    controlUrl: CONTROL_APP_URL,
    defaultPatientUrl: PATIENT_APP_URL,
    encryptionKey: DEV_CLINIC_DB_ENCRYPTION_KEY,
  },
  auth: signInByHeader as unknown as MiddlewareHandler<DockEnv>,
  publicContent: { reader: { ttlMs: 0 } },
});

async function call(level: AdminLevel | null, method: string, path: string, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: {
      ...(level ? { 'x-test-level': level } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON test bodies
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
const admin = (key: string) => `/api/admin/content/${key}`;
const live = async (key: string, lang = 'en') =>
  (await call(null, 'GET', `/api/public/content/${key}?lang=${lang}`)).body;

const saveDraft = (key: string, value: unknown, revision: string | null = null, lang = 'en') =>
  call('editor', 'PUT', `${admin(key)}/draft`, { lang, revision, value });
async function publishText(key: string, text: string): Promise<void> {
  const saved = await saveDraft(key, { text });
  const body = { lang: 'en', revision: saved.body.revision as string };
  expect((await call('super_admin', 'POST', `${admin(key)}/publish`, body)).status).toBe(200);
}

beforeAll(async () => {
  await buildWorld(s);
  for (const [level, id] of Object.entries(people)) {
    await s.control`INSERT INTO users (id, email, email_verified, full_name, is_super_admin)
      VALUES (${id}, ${`t071-${id}@example.test`}, true, 'Test Person', ${level === 'super_admin'})`;
    if (level !== 'super_admin') {
      await s.control`INSERT INTO admin_staff (user_id, level) VALUES (${id}, ${level})`;
    }
  }
});
afterAll(async () => {
  await s.end();
});

describe('drafts and publishing', () => {
  it('a draft stays private until a Super Admin publishes exactly that draft', async () => {
    const key = 'home.intro';
    const builtIn = await live(key);
    expect(builtIn.version).toBeNull();
    const first = await saveDraft(key, { text: 'First idea' });
    expect(first.status).toBe(200);
    expect((await live(key)).value).toEqual(builtIn.value);
    expect((await call(null, 'GET', admin(key))).status).toBe(401);
    const list = await call(null, 'GET', '/api/public/content');
    expect(JSON.stringify(list.body)).not.toContain('First idea');

    const second = await saveDraft(key, { text: 'Second idea' }, first.body.revision as string);
    const seen = await call('editor', 'GET', admin(key));
    expect(seen.body).toMatchObject({
      can_publish: false,
      draft: { value: { text: 'Second idea' }, revision: second.body.revision },
      version: null,
    });
    const publish = (revision: unknown) =>
      call('super_admin', 'POST', `${admin(key)}/publish`, { lang: 'en', revision });
    const stale = await publish(first.body.revision);
    expect([stale.status, stale.body.code]).toEqual([409, 'CONTENT_CHANGED']);
    expect((await publish(second.body.revision)).body).toEqual({ ok: true, version: 1 });
    expect(await live(key)).toMatchObject({ value: { text: 'Second idea' }, version: 1 });
    expect((await call('editor', 'GET', admin(key))).body.draft).toBeNull();
  });

  it('two editors cannot overwrite each other', async () => {
    const key = 'home.small_text';
    const first = await saveDraft(key, { text: 'One' });
    const lost = await saveDraft(key, { text: 'Two' });
    expect([lost.status, lost.body.code]).toEqual([409, 'CONTENT_CHANGED']);
    expect((await saveDraft(key, { text: 'Two' }, first.body.revision as string)).status).toBe(200);
  });

  it('an Editor cannot publish or restore, through the API or in the database', async () => {
    const key = 'demo.headline';
    const draft = await saveDraft(key, { text: 'Not yet' });
    const publish = await call('editor', 'POST', `${admin(key)}/publish`, {
      lang: 'en',
      revision: draft.body.revision,
    });
    const restore = await call('editor', 'POST', `${admin(key)}/restore`, {
      lang: 'en',
      version: 1,
    });
    expect([publish.status, restore.status]).toEqual([403, 403]);
    expect((await live(key)).version).toBeNull();

    await asRole(s.controlApp, { userId: people.editor, clinicId: null }, async (q) => {
      const writes = [
        `INSERT INTO content_versions (key, lang, version, value, published_by)
         VALUES ('legal.privacy', 'en', 1, '{}', app.current_user_id())`,
        `DELETE FROM content_drafts`,
        `INSERT INTO platform_audit_events (actor_user_id, action, target)
         VALUES (app.current_user_id(), 'content.published', 'content:x')`,
      ];
      for (const text of writes) {
        const res = await attempt(q, text, []);
        expect([text, res.ok && res.count > 0]).toEqual([text, false]);
      }
    });
    for (const userId of [people.support, randomUUID()]) {
      await asRole(s.controlApp, { userId, clinicId: null }, async (q) => {
        expect(await q`SELECT key FROM content_drafts`).toHaveLength(0);
        expect(await q`SELECT key FROM content_versions`).toHaveLength(0);
      });
    }
  });

  it('brings back an earlier version as a new one, and records it', async () => {
    const key = 'footer.line';
    await publishText(key, 'Old line');
    await publishText(key, 'New line');
    const restore = (version: number) =>
      call('super_admin', 'POST', `${admin(key)}/restore`, { lang: 'en', version });
    expect((await restore(1)).body).toEqual({ ok: true, version: 3 });
    expect(await live(key)).toMatchObject({ value: { text: 'Old line' }, version: 3 });
    expect((await restore(3)).body.code).toBe('ALREADY_LIVE');
    expect((await restore(9)).status).toBe(404);

    const { body } = await call('editor', 'GET', `${admin(key)}?version=2`);
    expect(body.version).toMatchObject({ version: 2, value: { text: 'New line' } });
    expect(body.versions.map((v: { version: number }) => v.version)).toEqual([3, 2, 1]);
    expect(body.versions[0].restored_from).toBe(1);

    const audit = await s.control`SELECT action, metadata FROM platform_audit_events
      WHERE target = ${`content:${key}:en`} ORDER BY created_at DESC LIMIT 1`;
    expect(audit[0]).toMatchObject({
      action: 'content.restored',
      metadata: { before: { version: 2 }, after: { version: 3, same_as_version: 1 } },
    });
  });

  it('two people publishing the same text at once cannot break the numbering', async () => {
    const key = 'home.button';
    const draft = await saveDraft(key, { text: 'Go' });
    const body = { lang: 'en', revision: draft.body.revision };
    const both = await Promise.all(
      [1, 2].map(() => call('super_admin', 'POST', `${admin(key)}/publish`, body)),
    );
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('refuses unknown items, languages, HTML and very large bodies', async () => {
    const value = { text: 'x' };
    expect((await saveDraft('home.nothing', value)).body.code).toBe('UNKNOWN_ITEM');
    expect((await saveDraft('brand.product_name', value, null, 'hi')).body.code).toBe(
      'UNKNOWN_LANGUAGE',
    );
    expect((await saveDraft('home.headline', value, null, 'fr')).status).toBe(400);
    const html = await saveDraft('home.closing_headline', { text: '<script>alert(1)</script>' });
    expect([html.status, html.body.code]).toEqual([400, 'INVALID_CONTENT']);
    expect((await saveDraft('brand.logo_light', { data: 'A'.repeat(500_000) })).status).toBe(413);
  });
});

describe('legal pages', () => {
  it('start as drafts that fit the rules, with nothing published', async () => {
    const drafts = await s.control<{ key: string; lang: string; value: unknown }[]>`
      SELECT key, lang, value FROM content_drafts WHERE updated_by IS NULL`;
    const legal = CONTENT_KEYS.filter((key) => key.startsWith('legal.'));
    expect(new Set(drafts.map((d) => d.key))).toEqual(new Set(legal));
    for (const { key, value } of drafts) {
      const item = findItem(key);
      expect(item && readStored(item, value), key).toEqual(value);
      expect(JSON.stringify(value)).toContain('DRAFT, not in force');
      expect((await live(key)).version).toBeNull();
    }
  });

  it('a published version keeps its text and date for ever', async () => {
    const key = 'legal.cookies';
    const { body } = await call('editor', 'GET', admin(key));
    expect(body.missing).toContain('DRAFT, not in force');
    const draft = body.draft.revision as string;
    const publish = (revision: string) =>
      call('super_admin', 'POST', `${admin(key)}/publish`, { lang: 'en', revision });
    const early = await publish(draft);
    expect([early.status, early.body.code]).toEqual([400, 'NOT_READY']);
    expect((await live(key)).version).toBeNull();

    const finished = {
      title: 'Cookie notice',
      body: [{ type: 'paragraph', content: [{ text: 'A made-up finished text.' }] }],
    };
    const saved = await saveDraft(key, finished, draft);
    expect(saved.body.missing).toEqual([]);
    const at = { lang: 'en', revision: saved.body.revision as string };
    expect((await call('super_admin', 'POST', `${admin(key)}/publish`, at)).status).toBe(200);
    expect(await live(key, 'hi')).toMatchObject({ lang: 'en', version: 1 });
    for (const text of [
      `UPDATE content_versions SET published_at = now()`,
      `DELETE FROM content_versions`,
      `TRUNCATE content_versions`,
    ]) {
      await expect(s.control.unsafe(text)).rejects.toThrow('kept for ever');
    }
    await asRole(s.controlApp, { userId: people.super_admin, clinicId: null }, async (q) => {
      const res = await attempt(
        q,
        `INSERT INTO content_versions (key, lang, version, value, published_by, published_at)
         VALUES ('legal.cookies', 'en', 9, '{}', app.current_user_id(), '2020-01-01')`,
        [],
      );
      expect(res.ok).toBe(false);
    });
  });
});

describe('logo', () => {
  it('is cleaned when saved and served as a picture after publishing', async () => {
    const key = 'brand.logo_dark';
    const svg = '<svg viewBox="0 0 4 4" onload="x()"><script>x()</script><path d="M0 0H4"/></svg>';
    const saved = await saveDraft(key, { data: Buffer.from(svg).toString('base64') });
    expect(saved.body.removed).toEqual(['script']);
    const address = `/api/public/content/${key}/image`;
    expect((await app.request(address)).status).toBe(404);
    const body = { lang: 'en', revision: saved.body.revision };
    await call('super_admin', 'POST', `${admin(key)}/publish`, body);
    const { items } = (await call(null, 'GET', '/api/public/content')).body;
    expect(items[key].value).toEqual({
      url: `${address}?v=1`,
      type: 'image/svg+xml',
      width: 4,
      height: 4,
    });
    const res = await app.request(items[key].value.url as string);
    expect(res.headers.get('content-type')).toBe('image/svg+xml');
    expect(await res.text()).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><path d="M0 0H4"/></svg>',
    );
    const value = saved.body.value as StoredImage;
    expect(value.width).toBe(4);
  });
});
