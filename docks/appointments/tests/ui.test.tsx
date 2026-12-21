import { DockProvider, DockRoute } from '@clinic-os/dock-sdk/react';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import { ui } from '../ui';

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
    expect(out).toContain('New Appointment');
    expect(out).toContain('Patient Name');
    expect(out).toContain('Patient Phone');
    expect(out).toContain('Day');
    expect(out).toContain('Week');
    expect(out).toContain('Confirm &amp; Send WhatsApp');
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
});
