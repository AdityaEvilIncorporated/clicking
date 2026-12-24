import { describe, expect, it } from 'vitest';
import { CONTENT_ITEMS } from '../../../../packages/station/src/content/items';
import { BUILT_IN_TEXT, FEATURES, PATIENT_DATA, PRICING, type Row } from './builtIn';

const paragraph = (text: string) => ({ type: 'paragraph', content: [{ text }] });
const rows = ({ title, rows: list }: { title: string; rows: Row[] }) => ({
  title,
  body: list.flatMap(([name, text]) => [
    { type: 'heading', level: 3, text: name },
    paragraph(text),
  ]),
});

describe('the words of the home page and of the content store', () => {
  it('are the same', () => {
    for (const [key, text] of Object.entries(BUILT_IN_TEXT)) {
      expect(CONTENT_ITEMS[key as keyof typeof BUILT_IN_TEXT].fallback, key).toEqual({ text });
    }
    expect(CONTENT_ITEMS['page.features'].fallback).toEqual(rows(FEATURES));
    expect(CONTENT_ITEMS['page.home_sections'].fallback).toEqual(rows(PATIENT_DATA));
    expect(CONTENT_ITEMS['page.pricing'].fallback).toEqual({
      title: PRICING.title,
      body: [paragraph(PRICING.text)],
    });
  });
});
