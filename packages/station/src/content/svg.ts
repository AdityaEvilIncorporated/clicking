// Rebuilds an SVG logo from a short list of drawing elements and attributes (T-071). Nothing from
// the upload is copied through: what is not on the lists below is left out, so scripts, event
// handlers, outside files, styles and animations cannot survive. A file that is not well formed is
// refused.
import { ContentError } from './errors';

const ELEMENTS = new Set(
  (
    'svg g path rect circle ellipse line polyline polygon defs clipPath ' +
    'linearGradient radialGradient stop title desc text tspan'
  ).split(' '),
);
const TEXT_ELEMENTS = new Set(['title', 'desc', 'text', 'tspan']);
const GRADIENTS = new Set(['linearGradient', 'radialGradient']);

/** May also be given inside a `style` attribute. */
const PRESENTATION = new Set(
  (
    'fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap ' +
    'stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset opacity color ' +
    'clip-path clip-rule stop-color stop-opacity display visibility ' +
    'font-family font-size font-weight font-style letter-spacing text-anchor'
  ).split(' '),
);
const ATTRIBUTES = new Set([
  ...PRESENTATION,
  ...(
    'id d points x y x1 y1 x2 y2 cx cy r rx ry fx fy fr dx dy width height viewBox transform ' +
    'preserveAspectRatio offset gradientUnits gradientTransform spreadMethod clipPathUnits'
  ).split(' '),
]);

const MAX_ELEMENTS = 5_000;
const MAX_DEPTH = 50;

const NAME = /[A-Za-z_][\w.:-]*/y;
const SPACE = /\s*/y;
const ATTRIBUTE_VALUE = /\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
const SAFE_VALUE = /^[\w\s.,#%()+'-]*$/;
const LOCAL_URL = /^url\(#[\w.-]+\)$/;

const broken = () => new ContentError('This SVG file is damaged. Export it again.');

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decode(raw: string): string {
  return raw.replace(/&([^;&]*)(;?)/g, (_all, name: string, end: string) => {
    const known = Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : undefined;
    if (end && known) return known;
    const number = /^#(?:x([\da-f]{1,6})|(\d{1,7}))$/i.exec(name);
    const code = number?.[1] ? parseInt(number[1], 16) : Number(number?.[2]);
    if (!end || !(code > 0 && code <= 0x10ffff)) throw broken();
    return String.fromCodePoint(code);
  });
}

const escape = (s: string) =>
  s.replace(/[\p{Cc}\p{Cs}]/gu, ' ').replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

function isSafeValue(value: string): boolean {
  return /url/i.test(value) ? LOCAL_URL.test(value) : SAFE_VALUE.test(value);
}

function cleanAttributes(name: string, given: Map<string, string>, inClipPath: boolean) {
  const kept = new Map<string, string>();
  const keep = (key: string, value: string) => {
    // Clip paths inside clip paths can be nested until the browser stops responding.
    if (key === 'clip-path' && (inClipPath || name === 'clipPath')) return;
    if (isSafeValue(value)) kept.set(key, value.trim());
  };
  for (const [key, value] of given) if (ATTRIBUTES.has(key)) keep(key, value);
  for (const line of (given.get('style') ?? '').split(';')) {
    const at = line.indexOf(':');
    const key = line.slice(0, Math.max(at, 0)).trim().toLowerCase();
    if (PRESENTATION.has(key)) keep(key, line.slice(at + 1).trim());
  }
  const href = given.get('href') ?? given.get('xlink:href');
  if (GRADIENTS.has(name) && href && /^#[\w.-]+$/.test(href)) kept.set('href', href);
  return kept;
}

/** Width and height in the drawing's own units; sets the viewBox when only a size was given. */
function sizeOf(root: Map<string, string>): { width: number; height: number } {
  const box = (root.get('viewBox') ?? '').split(/[\s,]+/).map(Number);
  const plain = (key: string) => Number((root.get(key) ?? '').replace(/px$/, ''));
  const [width, height] =
    box.length === 4 ? [box[2] ?? 0, box[3] ?? 0] : [plain('width'), plain('height')];
  if (!(width > 0 && height > 0 && width <= 10_000 && height <= 10_000)) {
    throw new ContentError('This SVG file has no size. Export it with a width and a height.');
  }
  if (box.length !== 4) root.set('viewBox', `0 0 ${width} ${height}`);
  return { width, height };
}

export interface CleanSvg {
  svg: string;
  width: number;
  height: number;
  /** Names of the elements that were left out, so the editor can say so. */
  removed: string[];
}

export function cleanSvg(source: string): CleanSvg {
  const src = source.replace(/^\ufeff/, '');
  const removed = new Set<string>();
  /** Open elements. `kept` is false for a left-out element and everything inside it. */
  const open: { name: string; kept: boolean }[] = [];
  let out = '';
  let size: { width: number; height: number } | null = null;
  let count = 0;
  let at = 0;

  const read = (re: RegExp): RegExpExecArray => {
    re.lastIndex = at;
    const found = re.exec(src);
    if (!found) throw broken();
    at = re.lastIndex;
    return found;
  };
  const skipPast = (end: string) => {
    const found = src.indexOf(end, at);
    if (found < 0) throw broken();
    at = found + end.length;
  };

  while (at < src.length) {
    const next = src.indexOf('<', at);
    const text = src.slice(at, next < 0 ? src.length : next);
    const parent = open.at(-1);
    if (text.trim()) {
      if (!parent) throw broken();
      if (parent.kept && TEXT_ELEMENTS.has(parent.name)) out += escape(decode(text));
    }
    if (next < 0) break;
    at = next;

    if (src.startsWith('<!--', at)) {
      at += 4;
      skipPast('-->');
    } else if (src.startsWith('<?', at)) {
      skipPast('?>');
    } else if (src.startsWith('<![CDATA[', at) && parent) {
      skipPast(']]>');
    } else if (src.startsWith('<!', at)) {
      throw new ContentError('This SVG file has a DOCTYPE. Export it again as a plain SVG.');
    } else if (src.startsWith('</', at)) {
      at += 2;
      const [name] = read(NAME);
      read(SPACE);
      if (src[at] !== '>' || parent?.name !== name) throw broken();
      at += 1;
      open.pop();
      if (parent.kept) out += `</${name}>`;
    } else {
      at += 1;
      const [name] = read(NAME);
      const given = new Map<string, string>();
      read(SPACE);
      while (src[at] !== '>' && !src.startsWith('/>', at)) {
        const [key] = read(NAME);
        const [, double, single] = read(ATTRIBUTE_VALUE);
        if (given.has(key)) throw broken();
        given.set(key, decode(double ?? single ?? ''));
        read(SPACE);
      }
      const closed = src[at] === '/';
      at += closed ? 2 : 1;

      count += 1;
      if (count > MAX_ELEMENTS || open.length >= MAX_DEPTH) {
        throw new ContentError('This SVG file is too complex for a logo.');
      }
      if (!parent && (name !== 'svg' || size)) throw broken();
      const allowed = ELEMENTS.has(name) && (name !== 'svg' || !parent);
      const kept = allowed && (parent?.kept ?? true);
      if (!allowed && parent?.kept) removed.add(name.slice(0, 40));
      if (kept) {
        const attributes = cleanAttributes(
          name,
          given,
          open.some((o) => o.name === 'clipPath'),
        );
        if (!parent) size = sizeOf(attributes);
        const xmlns = parent ? '' : ' xmlns="http://www.w3.org/2000/svg"';
        const rest = [...attributes].map(([key, value]) => ` ${key}="${escape(value)}"`).join('');
        out += `<${name}${xmlns}${rest}${closed ? '/' : ''}>`;
      }
      if (!closed) open.push({ name, kept });
    }
  }
  if (!size || open.length > 0) throw broken();
  return { svg: out, ...size, removed: [...removed].slice(0, 10) };
}
