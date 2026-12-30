import jsQR from 'jsqr';
import { DockProvider, DockRoute } from '@clinic-os/dock-sdk/react';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import { ui } from '../ui';
import { buildQrSvg } from '../ui/qr';

/** Paints the squares into pixels, as a phone's camera sees them, and reads them. */
function readQr(path: string, size: number): string | undefined {
  const scale = 4;
  const side = size * scale;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (const [, x, y] of path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
    for (let dy = 0; dy < scale; dy++) {
      const i = ((Number(y) * scale + dy) * side + Number(x) * scale) * 4;
      for (let dx = 0; dx < scale; dx++) pixels.fill(0, i + dx * 4, i + dx * 4 + 3);
    }
  }
  return jsQR(pixels, side, side)?.data;
}

async function html(enabled: string[]): Promise<string> {
  const { prelude } = await prerender(
    <DockProvider docks={[ui]} enabled={enabled}>
      <DockRoute path="/appointments" />
    </DockProvider>,
  );
  return new Response(prelude).text();
}

describe('appointments ui', () => {
  it('shows the LockedFeatureCard when the clinic lacks the dock', async () => {
    const out = await html([]);
    expect(out).toContain('Appointments is not active');
    expect(out).not.toContain('data-dock-page');
  });

  it('lazy-loads the A7 schedule + booking drawer when the dock is enabled', async () => {
    const out = await html(['appointments']);
    expect(out).toContain('data-dock-page="appointments"');
    expect(out).toContain('New appointment');
    expect(out).toContain('>Name<');
    expect(out).toContain('>Phone<');
    expect(out).toContain('Day');
    expect(out).toContain('Week');
    expect(out).toContain('>Book<');
    expect(out).not.toContain('fonts.googleapis.com');
    expect(out).not.toContain('material-symbols');
    expect(out).not.toContain('cdn.tailwindcss.com');
  });

  it('keeps Patient Name and Patient Phone inputs independently bound', () => {
    const sourcePath = fileURLToPath(new URL('../ui/AppointmentsPage.tsx', import.meta.url));
    const source = readFileSync(sourcePath, 'utf8');
    expect(source).not.toContain('handlePatientFieldChange');
    expect(source).not.toContain('patientInput');
    expect(source).toContain('value={patientName}');
    expect(source).toContain('onChange={(e) => setPatientName(e.target.value)}');
    expect(source).toContain('value={patientPhone}');
    expect(source).toContain('onChange={(e) => setPatientPhone(e.target.value)}');
  });

  it('draws booking codes that read back as the exact address', () => {
    for (const url of [
      'https://soma.example.test/p/book/care',
      'https://soma.example.test/p/book/sample-care-clinic-mumbai?doctor=00000000-0000-4000-8000-000000000001',
      `https://soma.example.test/p/book/${'long-name-'.repeat(9)}x?doctor=00000000-0000-4000-8000-000000000001`,
    ]) {
      const qr = buildQrSvg(url);
      expect(readQr(qr.path, qr.size)).toBe(url);
      expect(qr.svg).toContain(qr.path);
      expect(qr.svg).toContain(`viewBox="0 0 ${qr.size} ${qr.size}"`);
    }
  });
});
