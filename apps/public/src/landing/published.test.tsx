import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { LegalPage } from '../legal/LegalPage';
import { LEGAL_PAGES } from '../legal/pages';
import type { SiteContent } from '../shared/content';
import { whatsappDemoHref } from './demoData';
import { LandingPage, rowsOf } from './LandingPage';

const text = (words: string, version: number | null) => ({
  value: { text: words },
  lang: 'en' as const,
  version,
  published_at: null,
});

const SITE: SiteContent = {
  items: {
    'home.headline': text('A published headline', 2),
    'home.intro': text('Built-in words from the API', null),
    'contact.phone': text('+91 90000 00000', 1),
  },
  pages: [
    { key: 'legal.terms', title: 'Terms', lang: 'en', version: 1 },
    { key: 'legal.privacy', title: 'Privacy', lang: 'en', version: null },
  ],
};

describe('T-062: the public site shows what is published', () => {
  it('uses published words and keeps its own for the rest', () => {
    const html = renderToString(<LandingPage initialContent={SITE} />);
    expect(html).toContain('A published headline');
    expect(html).toContain('Soma runs your front desk');
    expect(html).not.toContain('Built-in words from the API');
    expect(html).toContain('href="tel:+919000000000"');
  });

  it('links only the legal pages that are published', () => {
    const html = renderToString(<LandingPage initialContent={SITE} />);
    expect(html).toContain('href="/legal/terms"');
    expect(html).not.toContain('href="/legal/privacy"');
    expect(renderToString(<LandingPage />)).not.toContain('href="/legal/');
  });

  it('sends WhatsApp to the published number, else to none', () => {
    expect(whatsappDemoHref(null)).toMatch(/^https:\/\/wa\.me\/\?text=/);
    expect(whatsappDemoHref('90000 00000')).toContain('wa.me/919000000000?');
    expect(whatsappDemoHref('090000-00000')).toContain('wa.me/919000000000?');
    expect(whatsappDemoHref('+91 90000 00000')).toContain('wa.me/919000000000?');
  });

  it('shows a published legal page with its version and date', () => {
    const page = LEGAL_PAGES[0];
    const html = renderToString(
      <LegalPage
        page={page}
        initialContent={{
          value: {
            title: 'Privacy policy',
            body: [{ type: 'paragraph', content: [{ text: 'Made-up text.' }] }],
          },
          lang: 'en',
          version: 3,
          published_at: '2026-12-24T00:00:00.000Z',
        }}
      />,
    );
    expect(html).toContain('Made-up text.');
    expect(html).toMatch(/Version(<!-- -->)? (<!-- -->)?3/);
    expect(html).toContain('24 December 2026');
  });

  it('says so when a legal page is not published', () => {
    const html = renderToString(
      <LegalPage
        page={LEGAL_PAGES[1]}
        initialContent={{ value: null, lang: 'en', version: null, published_at: null }}
      />,
    );
    expect(html).toContain('This page is not available yet.');
    expect(renderToString(<App initialPath="/legal/terms" />)).toContain('Opening the page');
  });

  it('reads rows only from heading and paragraph pairs', () => {
    const heading = { type: 'heading', level: 3, text: 'Name' } as const;
    const line = { type: 'paragraph', content: [{ text: 'Line' }] } as const;
    expect(rowsOf([heading, { ...line, content: [...line.content] }])).toEqual([['Name', 'Line']]);
    expect(rowsOf([heading])).toBeNull();
  });
});
