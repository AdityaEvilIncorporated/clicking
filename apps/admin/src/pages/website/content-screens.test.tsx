import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../../App';
import { sectionsFor } from '../../sections';
import { LegalPage } from '../legal/LegalPage';
import type { ContentDetail, ContentListResponse } from './api';
import { WebsitePage } from './WebsitePage';

const list = (key: string, kind: 'text' | 'legal', can: boolean): ContentListResponse => ({
  can_publish: can,
  items: [
    {
      key,
      kind,
      label: 'Made-up label',
      max: 90,
      languages: [{ lang: 'en', draft_saved_at: null, version: 2, published_at: null }],
    },
  ],
});

const detail = (over: Partial<ContentDetail>): ContentDetail => ({
  can_publish: true,
  key: 'home.headline',
  lang: 'en',
  kind: 'text',
  label: 'Home headline',
  max: 90,
  built_in: { text: 'Built-in words' },
  draft: {
    value: { text: 'Draft words' },
    revision: '00000000-0000-4000-8000-000000000001',
    updated_at: '2026-12-24T05:00:00.000Z',
  },
  version: null,
  versions: [
    { version: 2, published_at: '2026-12-24T04:00:00.000Z', restored_from: null },
    { version: 1, published_at: '2026-12-23T04:00:00.000Z', restored_from: null },
  ],
  missing: [],
  ...over,
});

const website = (can: boolean) =>
  renderToString(
    <WebsitePage
      initialList={list('home.headline', 'text', can)}
      initialDetail={detail({ can_publish: can })}
    />,
  );

describe('T-062: Website and Legal pages in the admin', () => {
  it('opens both sections for Super Admins and Editors only', () => {
    const keys = (level: 'super_admin' | 'editor' | 'support') =>
      sectionsFor(level).map((s) => s.key);
    expect(keys('super_admin')).toEqual(expect.arrayContaining(['website', 'legal']));
    expect(keys('editor')).toEqual(['website', 'legal']);
    expect(keys('support')).not.toContain('website');
    const editor = renderToString(
      <App initialAuthState="authenticated" initialLevel="editor" initialPath="/legal" />,
    );
    expect(editor).toContain('Legal pages');
  });

  it('shows the draft, what is live and earlier versions', () => {
    const html = website(true);
    for (const words of ['Draft words', 'Live, version 2', 'Save draft', 'Publish', 'Bring back']) {
      expect(html).toContain(words);
    }
  });

  it('gives someone who may only draft no Publish or Bring back button', () => {
    const html = website(false);
    expect(html).toContain('Save draft');
    expect(html).toContain('A Super Admin publishes.');
    expect(html).not.toMatch(/>Publish<\/button>/);
    expect(html).not.toContain('Bring back');
  });

  it('lists what a legal page is still missing', () => {
    const html = renderToString(
      <LegalPage
        initialList={list('legal.privacy', 'legal', true)}
        initialDetail={detail({
          key: 'legal.privacy',
          kind: 'legal',
          draft: {
            value: {
              title: 'Privacy policy',
              body: [{ type: 'paragraph', content: [{ text: 'Write to [EMAIL]' }] }],
            },
            revision: '00000000-0000-4000-8000-000000000001',
            updated_at: '2026-12-24T05:00:00.000Z',
          },
          missing: ['[EMAIL]'],
        })}
      />,
    );
    expect(html).toContain('Still missing:');
    expect(html).toContain('<li>[EMAIL]</li>');
  });
});
