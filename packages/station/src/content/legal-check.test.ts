import { describe, expect, it } from 'vitest';
import { missingInLegal } from './legal-check';
import type { Block } from './rich-text';

const check = (...body: Block[]) => missingInLegal({ title: 'Terms', body });
const line = (...texts: string[]) => texts.map((text) => ({ text }));

describe('what keeps a legal page from going live', () => {
  it('lets finished text through', () => {
    expect(
      check({ type: 'paragraph', content: line('A draft may be saved. Force majeure.') }),
    ).toEqual([]);
  });

  it('finds blanks in every kind of block, each once', () => {
    expect(
      check(
        { type: 'heading', level: 2, text: 'DRAFT, not in force.' },
        { type: 'paragraph', content: line('Write to [EMAIL] or [फ़ोन]. [EMAIL]') },
        {
          type: 'list',
          ordered: false,
          items: [line('Within [30] days of [BUSINESS ', 'ADDRESS]')],
        },
      ),
    ).toEqual(['DRAFT, not in force', '[EMAIL]', '[फ़ोन]', '[30]', '[BUSINESS ADDRESS]']);
  });

  it('reads the title, ignores letter case and catches a bracket left open', () => {
    expect(missingInLegal({ title: 'Draft not  in force [NAME', body: [] })).toEqual([
      'DRAFT, not in force',
      'a square bracket that is not closed',
    ]);
  });
});
