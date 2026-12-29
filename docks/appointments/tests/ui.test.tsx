import { DockProvider, DockRoute } from '@clinic-os/dock-sdk/react';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import { ui } from '../ui';
import { buildQrSvg, QUIET_ZONE } from '../ui/qr';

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

  it('builds a valid offline QR SVG with quiet zone for long booking URLs with doctor UUID', () => {
    const longUrl =
      'https://soma.anatomlabs.in/p/book/sample-care-clinic-mumbai?doctor=00000000-0000-4000-8000-000000000001';
    const qr = buildQrSvg(longUrl);
    expect(qr.size).toBeGreaterThanOrEqual(21 + QUIET_ZONE * 2);
    expect(qr.path).toContain('h1v1h-1z');
    expect(qr.svg).toContain('shape-rendering="crispEdges"');
    expect(qr.svg).toContain(`viewBox="0 0 ${qr.size} ${qr.size}"`);
    expect(qr.svg).not.toContain('http://api.');
  });
});
