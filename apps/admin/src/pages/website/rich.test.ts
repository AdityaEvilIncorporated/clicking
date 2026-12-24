import { describe, expect, it } from 'vitest';
import { newBox, retype, setLink, toBlocks, toBoxes, toggleBold, type RichBlock } from './rich';

const BLOCKS: RichBlock[] = [
  { type: 'heading', level: 2, text: 'Who we are' },
  {
    type: 'paragraph',
    content: [
      { text: 'Write to ' },
      { text: 'us', bold: true, href: 'mailto:a@example.test' },
      { text: '.' },
    ],
  },
  { type: 'list', ordered: true, items: [[{ text: 'One' }], [{ text: 'Two', bold: true }]] },
  { type: 'heading', level: 3, text: 'More' },
];

describe('the editor shape of rich text', () => {
  it('gives back exactly what it was given', () => {
    expect(toBlocks(toBoxes(BLOCKS))).toEqual(BLOCKS);
  });

  it('leaves out empty boxes and lines, and splits a paragraph at a new line', () => {
    const boxes = [
      newBox('heading'),
      retype(newBox('paragraph'), '  First \n\n Second\t2 '),
      retype(newBox('list'), '\n'),
    ];
    expect(toBlocks(boxes)).toEqual([
      { type: 'paragraph', content: [{ text: 'First' }] },
      { type: 'paragraph', content: [{ text: 'Second 2' }] },
    ]);
  });

  it('keeps bold and links on their words while text is typed around them', () => {
    let box = retype(newBox('paragraph'), 'call the clinic');
    box = setLink(toggleBold(box, 9, 15), 9, 15, 'tel:+910000000000');
    // One edit at a time, as typing is: first at the start, then at the end.
    box = retype(box, 'Please call the clinic');
    box = retype(box, 'Please call the clinic now');
    expect(toBlocks([box])).toEqual([
      {
        type: 'paragraph',
        content: [
          { text: 'Please call the ' },
          { text: 'clinic', bold: true, href: 'tel:+910000000000' },
          { text: ' now' },
        ],
      },
    ]);
    const at = box.text.indexOf('clinic');
    box = setLink(toggleBold(box, at, at + 6), at, at + 6, null);
    expect(toBlocks([box])).toEqual([
      { type: 'paragraph', content: [{ text: 'Please call the clinic now' }] },
    ]);
  });
});
