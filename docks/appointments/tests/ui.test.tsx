import { DockProvider, DockRoute } from '@clinic-os/dock-sdk/react';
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
    expect(out).toContain('Day');
    expect(out).toContain('Week');
    expect(out).toContain('Confirm &amp; Send WhatsApp');
    expect(out).not.toContain('fonts.googleapis.com');
    expect(out).not.toContain('material-symbols');
    expect(out).not.toContain('cdn.tailwindcss.com');
  });
});
