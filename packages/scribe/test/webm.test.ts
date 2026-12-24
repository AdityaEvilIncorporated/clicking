import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { joinWebm, WebmFormatError } from '../src/index';

/*
 * The fixtures are one second each of a plain tone, recorded by Chromium's MediaRecorder with the
 * recorder's own settings. No voices.
 */
const piece = (n: number): Uint8Array =>
  new Uint8Array(readFileSync(new URL(`./fixtures/piece-${n}.webm`, import.meta.url)));
const PIECES = [piece(0), piece(1), piece(2)];

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const count = (b: Uint8Array, pattern: string): number => hex(b).split(pattern).length - 1;

/** Absolute times of every block in a joined file (its sizes are always four bytes). */
function blockTimes(file: Uint8Array): number[] {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const size = (at: number) => view.getUint32(at) & 0x0fffffff;
  const out: number[] = [];
  let cluster = 0;
  let at = hex(file).indexOf('1f43b675') / 2;
  while (at < file.length) {
    if (view.getUint32(at) === 0x1f43b675) at += 8;
    else if (file[at] === 0xe7) {
      cluster = view.getUint32(at + 5);
      at += 9;
    } else if (file[at] === 0xa3) {
      out.push(cluster + view.getInt16(at + 6));
      at += 5 + size(at + 1);
    } else throw new Error(`unexpected element at ${at}`);
  }
  return out;
}

describe('joinWebm (T-122)', () => {
  it('makes one file with one header and one clock that never jumps back', () => {
    const joined = joinWebm(PIECES);
    expect(count(joined, '1a45dfa3')).toBe(1);
    expect(count(joined, '18538067')).toBe(1);
    const times = blockTimes(joined);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    // Three seconds in, not one: the later pieces are really there.
    expect(times.at(-1)).toBeGreaterThan(2_700);
    expect(times.at(-1)).toBeLessThan(3_300);
  });

  it('keeps every packet of a long visit', () => {
    const [piece] = PIECES;
    if (!piece) throw new Error('fixture missing');
    const one = blockTimes(joinWebm([piece, piece])).length / 2;
    const many = blockTimes(joinWebm(Array.from({ length: 180 }, () => piece)));
    expect(many).toHaveLength(one * 180);
    expect(many.at(-1)).toBeGreaterThan(170_000);
  });

  it('returns a copy of a single piece, so wiping one does not wipe the other', () => {
    const only = piece(0);
    const out = joinWebm([only]);
    only.fill(0);
    expect(hex(out)).toBe(hex(piece(0)));
  });

  it('refuses what it can not read instead of leaving words out', () => {
    const cut = piece(1).slice(0, 700);
    expect(() => joinWebm([])).toThrow(WebmFormatError);
    expect(() => joinWebm([piece(0), new Uint8Array([1, 2, 3])])).toThrow(WebmFormatError);
    expect(() => joinWebm([piece(0), cut])).toThrow(WebmFormatError);
  });
});
