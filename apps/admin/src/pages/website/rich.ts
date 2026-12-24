// The editor's own shape of a rich text (T-062). Each box holds plain text, and every character
// remembers whether it is bold or a link. The editor never sees or writes HTML.

export interface RichSpan {
  text: string;
  bold?: true;
  href?: string;
}
export type RichBlock =
  | { type: 'heading'; level: 2 | 3; text: string }
  | { type: 'paragraph'; content: RichSpan[] }
  | { type: 'list'; ordered: boolean; items: RichSpan[][] };

export type Mark = { bold?: true; href?: string } | null;
export interface Line {
  text: string;
  /** One for each character of `text`. */
  marks: Mark[];
}

export type BoxType = 'paragraph' | 'heading' | 'subheading' | 'list' | 'numbered';
/** One box in the editor. In a list, each line of the box is one point. */
export interface Box extends Line {
  id: number;
  type: BoxType;
}

let lastId = 0;
export const newBox = (type: BoxType, line: Line = { text: '', marks: [] }): Box => ({
  ...line,
  id: ++lastId,
  type,
});

const same = (a: Mark, b: Mark) => a?.bold === b?.bold && a?.href === b?.href;
const tidy = (mark: Mark): Mark => (mark && (mark.bold || mark.href) ? mark : null);

function lineOf(spans: readonly RichSpan[]): Line {
  const marks: Mark[] = [];
  let text = '';
  for (const span of spans) {
    text += span.text;
    const mark = tidy({
      ...(span.bold ? { bold: true as const } : {}),
      ...(span.href ? { href: span.href } : {}),
    });
    for (let i = 0; i < span.text.length; i++) marks.push(mark);
  }
  return { text, marks };
}

export function spansOf({ text, marks }: Line): RichSpan[] {
  const spans: RichSpan[] = [];
  let from = 0;
  for (let i = 1; i <= text.length; i++) {
    const mark = marks[from] ?? null;
    if (i < text.length && same(marks[i] ?? null, mark)) continue;
    spans.push({ text: text.slice(from, i), ...mark });
    from = i;
  }
  return spans;
}

const join = (lines: Line[]): Line => ({
  text: lines.map((l) => l.text).join('\n'),
  marks: lines.flatMap((l, i) => (i === 0 ? l.marks : [null, ...l.marks])),
});

const cut = (line: Line, from: number, to: number): Line => ({
  text: line.text.slice(from, to),
  marks: line.marks.slice(from, to),
});

/** The lines that hold something, without spaces at either end. */
function linesOf(box: Line): Line[] {
  const lines: Line[] = [];
  let from = 0;
  for (const raw of box.text.split('\n')) {
    const start = from + raw.length - raw.trimStart().length;
    const length = raw.trim().length;
    if (length > 0) {
      const line = cut(box, start, start + length);
      lines.push({ ...line, text: line.text.replaceAll('\t', ' ') });
    }
    from += raw.length + 1;
  }
  return lines;
}

export function toBoxes(blocks: readonly RichBlock[]): Box[] {
  return blocks.map((block) => {
    if (block.type === 'heading') {
      return newBox(block.level === 2 ? 'heading' : 'subheading', lineOf([{ text: block.text }]));
    }
    if (block.type === 'paragraph') return newBox('paragraph', lineOf(block.content));
    return newBox(block.ordered ? 'numbered' : 'list', join(block.items.map(lineOf)));
  });
}

/** Empty boxes and lines are left out. A new line in a paragraph starts another paragraph. */
export function toBlocks(boxes: readonly Box[]): RichBlock[] {
  return boxes.flatMap((box): RichBlock[] => {
    const lines = linesOf(box);
    if (lines.length === 0) return [];
    if (box.type === 'heading' || box.type === 'subheading') {
      const level = box.type === 'heading' ? 2 : 3;
      return [{ type: 'heading', level, text: lines.map((l) => l.text).join(' ') }];
    }
    if (box.type === 'paragraph') {
      return lines.map((line) => ({ type: 'paragraph', content: spansOf(line) }));
    }
    return [{ type: 'list', ordered: box.type === 'numbered', items: lines.map(spansOf) }];
  });
}

/** Keeps the marks in place while the person types: only the changed middle is new. */
export function retype<T extends Line>(line: T, text: string): T {
  const old = line.text;
  const most = Math.min(old.length, text.length);
  let start = 0;
  while (start < most && old[start] === text[start]) start++;
  let end = 0;
  while (end < most - start && old[old.length - 1 - end] === text[text.length - 1 - end]) end++;
  const before = line.marks[start - 1] ?? null;
  const after = line.marks[old.length - end] ?? null;
  // Typing inside bold text or a link stays bold or linked; at its edge it does not.
  const inherit = same(before, after) ? before : null;
  const marks = [
    ...line.marks.slice(0, start),
    ...Array<Mark>(text.length - start - end).fill(inherit),
    ...line.marks.slice(old.length - end),
  ];
  return { ...line, text, marks };
}

const change = <T extends Line>(line: T, from: number, to: number, edit: (m: Mark) => Mark): T => ({
  ...line,
  marks: line.marks.map((mark, i) => (i >= from && i < to ? tidy(edit(mark)) : mark)),
});

/** Makes the chosen words bold, or plain again when all of them are bold already. */
export function toggleBold<T extends Line>(line: T, from: number, to: number): T {
  const all = line.marks.slice(from, to).every((m) => m?.bold);
  return change(line, from, to, (mark) => {
    const href = mark?.href ? { href: mark.href } : {};
    return all ? href : { ...href, bold: true };
  });
}

/** `href` null takes the link away. */
export function setLink<T extends Line>(line: T, from: number, to: number, href: string | null): T {
  return change(line, from, to, (mark) => ({
    ...(mark?.bold ? { bold: true as const } : {}),
    ...(href ? { href } : {}),
  }));
}
