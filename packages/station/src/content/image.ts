// Logo uploads (T-071): PNG, or SVG rebuilt by ./svg. The type comes from the bytes, never from a
// file name or from what the browser says.
import { ContentError } from './errors';
import { cleanSvg } from './svg';

export const MAX_IMAGE_BYTES = 200_000;
export const IMAGE_TYPES = ['image/png', 'image/svg+xml'] as const;

export interface StoredImage {
  type: (typeof IMAGE_TYPES)[number];
  width: number;
  height: number;
  /** Base64. */
  data: string;
}

export function fromBase64(data: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
}

function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8_192) {
    text += String.fromCharCode(...bytes.subarray(i, i + 8_192));
  }
  return btoa(text);
}

const PNG_START = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** What a picture needs. Comments, location and other notes in the file are left out. */
const PNG_PARTS = new Set(['IHDR', 'PLTE', 'tRNS', 'gAMA', 'sRGB', 'IDAT', 'IEND']);
const MAX_PNG_SIDE = 4_000;

function cleanPng(bytes: Uint8Array): StoredImage {
  const broken = () => new ContentError('This PNG file is damaged. Export it again.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kept: Uint8Array[] = [bytes.subarray(0, 8)];
  const seen = new Set<string>();
  let [width, height, at] = [0, 0, 8];
  while (!seen.has('IEND')) {
    if (at + 12 > bytes.length) throw broken();
    const length = view.getUint32(at);
    const end = at + 12 + length;
    if (end > bytes.length) throw broken();
    const name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if ((seen.size === 0) !== (name === 'IHDR')) throw broken();
    if (name === 'IHDR') {
      if (length !== 13) throw broken();
      [width, height] = [view.getUint32(at + 8), view.getUint32(at + 12)];
    }
    seen.add(name);
    if (PNG_PARTS.has(name)) kept.push(bytes.subarray(at, end));
    at = end;
  }
  if (!seen.has('IDAT') || width === 0 || height === 0) throw broken();
  if (width > MAX_PNG_SIDE || height > MAX_PNG_SIDE) {
    throw new ContentError(`Use a picture of at most ${MAX_PNG_SIDE} by ${MAX_PNG_SIDE} pixels.`);
  }
  const out = new Uint8Array(kept.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of kept) {
    out.set(part, offset);
    offset += part.length;
  }
  return { type: 'image/png', width, height, data: toBase64(out) };
}

export function readImage(data: string): { image: StoredImage; removed: string[] } {
  const tooLarge = new ContentError(`Use a file of at most ${MAX_IMAGE_BYTES / 1000} KB.`);
  if (data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) throw tooLarge;
  const notImage = new ContentError('Use a PNG or an SVG file.');
  let bytes: Uint8Array;
  try {
    bytes = fromBase64(data);
  } catch {
    throw notImage;
  }
  if (PNG_START.every((byte, i) => bytes[i] === byte)) {
    return { image: cleanPng(bytes), removed: [] };
  }
  let source: string;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw notImage;
  }
  if (!/^\s*</.test(source)) throw notImage;
  const { svg, width, height, removed } = cleanSvg(source);
  const cleaned = new TextEncoder().encode(svg);
  if (cleaned.length > MAX_IMAGE_BYTES) throw tooLarge;
  return { image: { type: 'image/svg+xml', width, height, data: toBase64(cleaned) }, removed };
}
