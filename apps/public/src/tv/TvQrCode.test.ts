import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import { drawQr } from './TvQrCode';

/** Paints the drawing at 4 pixels a square, the way a screen shows it, and scans it (L-154). */
function scan({ size, path }: { size: number; path: string }): string | null {
  const scale = 4;
  const side = size * scale;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (const [, x, y] of path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
    for (let dy = 0; dy < scale; dy++) {
      for (let dx = 0; dx < scale; dx++) {
        const at = ((Number(y) * scale + dy) * side + Number(x) * scale + dx) * 4;
        pixels.fill(0, at, at + 3);
      }
    }
  }
  return jsQR(pixels, side, side)?.data ?? null;
}

describe('waiting-room TV check-in code', () => {
  it('scans to the clinic’s check-in page', async () => {
    const url = 'https://soma.anatomlabs.in/p/checkin/a-clinic-with-a-fairly-long-name';
    expect(scan(await drawQr(url))).toBe(url);
  });
});
