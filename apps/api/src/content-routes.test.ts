import type { PublishedRow } from '@clinic-os/station/content';
import { describe, expect, it } from 'vitest';
import { createApp } from './index';

const row = (key: string, value: object, version = 1): PublishedRow => ({
  key,
  lang: 'en',
  version,
  published_at: '2026-12-24T00:00:00.000Z',
  value,
});
const appWith = (rows: PublishedRow[]) =>
  createApp({ publicContent: { load: () => Promise.resolve(rows) } });
const down = createApp({ publicContent: { load: () => Promise.reject(new Error('down')) } });

interface Body {
  items: Record<string, { value: unknown; version: number | null }>;
  pages: { key: string; title: string; version: number | null }[];
  value: unknown;
  version: number | null;
}
const json = async (res: Response) => (await res.json()) as Body;

describe('public content', () => {
  it('sends published texts, logo addresses and a list of pages', async () => {
    const res = await appWith([
      row('home.headline', { text: 'Published' }, 4),
      row('brand.logo_light', { type: 'image/png', width: 2, height: 1 }, 7),
      row('legal.privacy', { title: 'Privacy at Soma' }, 2),
    ]).request('/api/public/content');
    expect(res.headers.get('cache-control')).toContain('max-age=60');
    const { items, pages } = await json(res);
    expect(items['home.headline']).toMatchObject({ value: { text: 'Published' }, version: 4 });
    expect(items['brand.logo_light']?.value).toEqual({
      url: '/api/public/content/brand.logo_light/image?v=7',
      type: 'image/png',
      width: 2,
      height: 1,
    });
    expect(items['brand.logo_dark']?.value).toBeNull();
    expect(pages).toContainEqual(
      expect.objectContaining({ key: 'legal.privacy', title: 'Privacy at Soma', version: 2 }),
    );
    expect(pages).toContainEqual(expect.objectContaining({ key: 'legal.terms', version: null }));
  });

  it('answers with the built-in texts when the store is down', async () => {
    const list = await down.request('/api/public/content?lang=hi');
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toBe('public, max-age=10');
    expect((await json(list)).items['brand.product_name']?.value).toEqual({ text: 'Soma' });
    const page = await down.request('/api/public/content/legal.privacy');
    expect(page.status).toBe(200);
    const body = await json(page);
    expect(body.version).toBeNull();
    expect(JSON.stringify(body.value)).toContain('not available right now');
    expect((await down.request('/api/public/content/brand.logo_light/image')).status).toBe(404);
    // No database configured at all.
    expect((await createApp().request('/api/public/content')).status).toBe(200);
  });

  it('serves a logo as a picture that cannot run anything', async () => {
    const data = Buffer.from('<svg/>').toString('base64');
    const app = appWith([
      row('brand.logo_light', { type: 'image/svg+xml', width: 1, height: 1, data }, 7),
    ]);
    const res = await app.request('/api/public/content/brand.logo_light/image?v=7');
    expect(await res.text()).toBe('<svg/>');
    expect(Object.fromEntries(res.headers)).toMatchObject({
      'content-type': 'image/svg+xml',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'public, max-age=31536000, immutable',
    });
    const old = await app.request('/api/public/content/brand.logo_light/image?v=6');
    expect(old.headers.get('cache-control')).toContain('max-age=60');
  });

  it('refuses unknown items and languages', async () => {
    const app = appWith([]);
    expect((await app.request('/api/public/content/home.nothing')).status).toBe(404);
    expect((await app.request('/api/public/content/home.headline/image')).status).toBe(404);
    expect((await app.request('/api/public/content/brand.logo_light')).status).toBe(404);
    expect((await app.request('/api/public/content?lang=fr')).status).toBe(400);
  });

  it('names the release of the medicine list in use, and never says "none" when it does not know', async () => {
    const ask = (loadRelease: () => Promise<string | null>) =>
      createApp({ publicContent: { loadRelease } }).request('/api/public/medicine-list');
    const res = await ask(() => Promise.resolve('2026-12-15'));
    expect(await res.json()).toEqual({ ok: true, release: '2026-12-15' });
    expect(await (await ask(() => Promise.resolve(null))).json()).toMatchObject({ release: null });
    const unknown = await ask(() => Promise.reject(new Error('down')));
    expect(unknown.status).toBe(503);
    expect(await unknown.json()).not.toHaveProperty('release');
  });
});
