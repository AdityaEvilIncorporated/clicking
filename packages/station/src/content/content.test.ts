import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  CONTENT_ITEMS,
  CONTENT_KEYS,
  ContentError,
  createPublishedReader,
  findItem,
  fromBase64,
  parseContent,
  pickPublished,
  readStored,
  type ContentItem,
  type PublishedRow,
  type StoredImage,
} from './index';

const item = (key: string): ContentItem => {
  const found = findItem(key);
  if (!found) throw new Error(`no item ${key}`);
  return found;
};
const save = (key: string, value: unknown) => parseContent(item(key), value).value;
const page = (...body: unknown[]) => ({ title: 'Test page', body });
const paragraph = (span: object) => ({ type: 'paragraph', content: [{ text: 'Hello', ...span }] });

describe('known items', () => {
  it('finds only listed keys', () => {
    for (const key of ['home.nothing', 'toString', '__proto__', '']) {
      expect(findItem(key)).toBeNull();
    }
  });

  it('every built-in text fits its own rules, and legal pages have no built-in legal text', () => {
    for (const key of CONTENT_KEYS) {
      const { fallback, kind } = CONTENT_ITEMS[key];
      if (fallback) expect(readStored(item(key), fallback), key).toEqual(fallback);
      if (kind === 'legal') expect(JSON.stringify(fallback)).toContain('not available right now');
    }
  });

  it('holds a text to its shape and length', () => {
    expect(save('home.headline', { text: '  A < B, and <3  ' })).toEqual({ text: 'A < B, and <3' });
    expect(save('home.headline', { text: 'क्लिनिक' })).toEqual({ text: 'क्लिनिक' });
    expect(() => save('home.headline', { text: 'x'.repeat(91) })).toThrow('at most 90 characters');
    for (const bad of ['', '  ', 'two\nlines', 'null\u0000', 'turned\u202eround', '\ud800']) {
      expect(() => save('home.headline', { text: bad }), JSON.stringify(bad)).toThrow(ContentError);
    }
    for (const bad of [null, 'text', { text: 5 }, { text: 'a', html: '<b>' }, {}]) {
      expect(() => save('home.headline', bad)).toThrow('right shape');
    }
    expect(save('contact.email', { text: 'help@example.test' })).toBeTruthy();
    expect(() => save('contact.email', { text: 'help' })).toThrow('Write an email address');
    expect(() => save('contact.phone', { text: 'call me now' })).toThrow('Write a phone number');
  });
});

describe('rich text', () => {
  it('keeps headings, paragraphs, lists, bold and the three kinds of link', () => {
    const value = page(
      { type: 'heading', level: 2, text: 'Heading' },
      paragraph({ bold: true }),
      paragraph({ href: 'https://example.test/a?b=1#c' }),
      { type: 'list', ordered: true, items: [[{ text: 'Mail', href: 'mailto:a@example.test' }]] },
      { type: 'list', ordered: false, items: [[{ text: 'Call', href: 'tel:+910000000000' }]] },
    );
    expect(save('legal.terms', value)).toEqual(value);
  });

  it.each([
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '</p>',
    '<!-- x -->',
    '<?php',
  ])('refuses HTML: %s', (html) => {
    expect(() => save('home.headline', { text: html })).toThrow('HTML is not allowed');
    for (const block of [
      paragraph({ text: html }),
      { type: 'heading', level: 2, text: html },
      { type: 'list', ordered: false, items: [[{ text: html }]] },
    ]) {
      expect(() => save('page.about', page(block))).toThrow('HTML is not allowed');
    }
    expect(() => save('page.about', { ...page(paragraph({})), title: html })).toThrow('HTML');
  });

  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' https://example.test',
    'java\tscript:alert(1)',
    'data:text/html,x',
    'http://example.test',
    '//example.test',
    '/privacy',
    'https://',
    'https://user:pw@example.test',
    'https://example.test/"onclick="x',
    'mailto:',
    'tel:javascript',
  ])('refuses the link %s', (href) => {
    expect(() => save('page.about', page(paragraph({ href })))).toThrow('Links must start with');
  });

  it('refuses other blocks, other fields and too much text', () => {
    for (const block of [
      { type: 'html', html: 'x' },
      { type: 'heading', level: 1, text: 'x' },
      paragraph({ onclick: 'x' }),
      paragraph({ bold: 'yes' }),
      { ...paragraph({}), style: 'x' },
    ]) {
      expect(() => save('page.about', page(block))).toThrow(ContentError);
    }
    const long = paragraph({ text: 'x'.repeat(5_000) });
    expect(() => save('page.about', page(...Array<object>(7).fill(long)))).toThrow('30000');
    expect(() => save('page.about', page())).toThrow('Write something first');
  });
});

const upload = (file: string | Uint8Array) =>
  parseContent(item('brand.logo_light'), { data: Buffer.from(file).toString('base64') });
const cleaned = (svg: string) => {
  const { value, removed } = upload(svg);
  return { out: new TextDecoder().decode(fromBase64((value as StoredImage).data)), removed };
};
const svg = (inside: string, attributes = 'viewBox="0 0 10 20"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${inside}</svg>`;

describe('SVG logos', () => {
  it('keeps the drawing', () => {
    const drawing =
      '<defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs>' +
      '<g transform="rotate(5 1,2)"><path d="M1 2A5 5 0 0 1 9 9Z" fill="url(#g)"/></g>' +
      '<text x="1">A &#38; B</text>';
    const { out, removed } = cleaned(`<?xml version="1.0"?><!-- note -->${svg(drawing)}\n`);
    expect(out).toBe(svg(drawing));
    expect(removed).toEqual([]);
    expect(upload(svg(drawing)).value).toMatchObject({
      type: 'image/svg+xml',
      width: 10,
      height: 20,
    });
    expect(cleaned(out).out).toBe(out);
  });

  it('turns a style attribute into plain attributes, and a size into a viewBox', () => {
    const { out } = cleaned(
      svg('<path style="fill:#123456; background:url(//x)" d="M0 0"/>', 'width="5px" height="6"'),
    );
    expect(out).toContain('viewBox="0 0 5 6"');
    expect(out).toContain('<path d="M0 0" fill="#123456"/>');
  });

  it.each([
    ['<script>alert(1)</script>', 'script'],
    ['<foreignObject><body onload="alert(1)"/></foreignObject>', 'foreignObject'],
    ['<a href="javascript:alert(1)"><path d="M0 0"/></a>', 'a'],
    ['<image href="https://x.test/a.png"/>', 'image'],
    ['<use href="#a"/>', 'use'],
    ['<style>@import url(https://x.test/a.css)</style>', 'style'],
    ['<animate attributeName="href" to="javascript:alert(1)"/>', 'animate'],
    ['<x:script xmlns:x="http://www.w3.org/2000/svg">alert(1)</x:script>', 'x:script'],
    ['<SCRIPT>alert(1)</SCRIPT>', 'SCRIPT'],
    ['<script href="https://x.test/a.js"/>', 'script'],
    ['<svg onload="alert(1)"/>', 'svg'],
  ])('leaves out %s and says so', (bad, name) => {
    const { out, removed } = cleaned(svg(`${bad}<path d="M0 0"/>`));
    expect(out).toBe(svg('<path d="M0 0"/>'));
    expect(removed).toEqual([name]);
  });

  it.each([
    'onload="alert(1)"',
    'fill="url(https://x.test/a)"',
    'fill="u&#114;l(//x.test)"',
    'fill="url(#a) url(//x.test)"',
    'style="fill:url(javascript:alert(1))"',
    'href="javascript:alert(1)"',
    'xlink:href="#a"',
    'fill="expression\\28 1)"',
    'fill="&lt;script&gt;"',
    'class="a"',
  ])('leaves out the attribute %s', (attribute) => {
    expect(cleaned(svg(`<path ${attribute} d="M0 0"/>`)).out).toBe(svg('<path d="M0 0"/>'));
  });

  it('cannot be made to write markup from text', () => {
    const { out } = cleaned(svg('<title>&lt;script&gt;alert(1)&lt;/script&gt;</title>'));
    expect(out).not.toContain('<script');
  });

  it('refuses nested clip paths, which can freeze a browser', () => {
    const { out } = cleaned(
      svg(
        '<clipPath id="a"><path clip-path="url(#b)" d="M0 0"/></clipPath><g clip-path="url(#a)"/>',
      ),
    );
    expect(out).toContain('<clipPath id="a"><path d="M0 0"/></clipPath><g clip-path="url(#a)"/>');
  });

  it.each([
    ['a DOCTYPE', '<!DOCTYPE svg [<!ENTITY a "b">]><svg viewBox="0 0 1 1"/>', 'DOCTYPE'],
    ['an unclosed element', svg('<g>'), 'damaged'],
    ['crossed elements', svg('<g><path></g></path>'), 'damaged'],
    ['a repeated attribute', svg('<g id="a" id="b"/>'), 'damaged'],
    ['an unquoted attribute', svg('<g id=a/>'), 'damaged'],
    ['an unknown entity', svg('<title>&bomb;</title>'), 'damaged'],
    ['two roots', svg('') + svg(''), 'damaged'],
    ['an HTML page', '<html></html>', 'damaged'],
    ['no size', svg('', ''), 'no size'],
    ['too deep', svg('<g>'.repeat(60) + '</g>'.repeat(60)), 'too complex'],
    ['too many parts', svg('<g/>'.repeat(5_001)), 'too complex'],
    ['plain text', 'hello', 'PNG or an SVG'],
    ['too large', svg(`<title>${'x'.repeat(200_000)}</title>`), '200 KB'],
  ])('refuses %s', (_name, file, message) => {
    expect(() => upload(file)).toThrow(message);
  });
});

function chunk(name: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(name, 4, 'latin1');
  out.set(data, 8);
  return out;
}
function png(width = 2, extra: Buffer[] = []): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(1, 4);
  head.set([8, 6], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    ...extra,
    chunk('IDAT', deflateSync(Buffer.alloc(9))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('PNG logos', () => {
  it('keeps the picture and drops notes and anything after the end', () => {
    const note = chunk('tEXt', Buffer.from('Author\0Made-up Name'));
    const { value } = upload(Buffer.concat([png(2, [note]), Buffer.from('<script>')]));
    expect(value).toMatchObject({ type: 'image/png', width: 2, height: 1 });
    expect(Buffer.from((value as StoredImage).data, 'base64').equals(png())).toBe(true);
  });

  it('refuses a damaged or huge picture, and other file types', () => {
    expect(() => upload(png().subarray(0, 40))).toThrow('damaged');
    expect(() => upload(png().subarray(0, 8))).toThrow('damaged');
    expect(() => upload(png(50_000))).toThrow('4000 by 4000');
    expect(() => upload(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toThrow('PNG or an SVG');
    expect(() => parseContent(item('brand.logo_light'), { data: '***' })).toThrow('PNG or an SVG');
  });
});

describe('what the public site gets', () => {
  const row = (over: Partial<PublishedRow> = {}): PublishedRow => ({
    key: 'home.headline',
    lang: 'en',
    version: 3,
    published_at: '2026-12-24T00:00:00.000Z',
    value: { text: 'Published' },
    ...over,
  });

  it('prefers the asked language, then English, then the built-in text', () => {
    const hindi = row({ lang: 'hi', value: { text: 'हिन्दी' } });
    const pick = (rows: PublishedRow[] | null) => pickPublished('home.headline', 'hi', rows);
    expect(pick([row(), hindi])).toMatchObject({ lang: 'hi', value: { text: 'हिन्दी' } });
    expect(pick([row()])).toMatchObject({ lang: 'en', version: 3 });
    const builtIn = { value: CONTENT_ITEMS['home.headline'].fallback, lang: 'en', version: null };
    expect(pick([])).toMatchObject(builtIn);
    expect(pick(null)).toMatchObject(builtIn);
    expect(pick([row({ value: { html: '<b>' } })])).toMatchObject(builtIn);
  });

  it('reuses an answer, and keeps the last one while the store is down', async () => {
    let time = 0;
    let calls = 0;
    let down = false;
    const load = () => {
      calls += 1;
      return down ? Promise.reject(new Error('down')) : Promise.resolve([row()]);
    };
    const read = createPublishedReader({ ttlMs: 100, retryMs: 50, now: () => time });
    expect(await read(null, load)).toEqual({ rows: [row()], live: true });
    time = 99;
    await read(null, load);
    expect(calls).toBe(1);
    down = true;
    time = 100;
    expect(await read(null, load)).toEqual({ rows: [row()], live: false });
    time = 149;
    expect(await read('page.about', load)).toEqual({ rows: null, live: false });
    expect(calls).toBe(2);
    down = false;
    time = 150;
    expect((await read(null, load)).live).toBe(true);
  });

  it('does not wait for a store that never answers', async () => {
    const read = createPublishedReader({ timeoutMs: 10 });
    expect(await read(null, () => new Promise(() => undefined))).toEqual({
      rows: null,
      live: false,
    });
  });
});
