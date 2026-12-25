import { DockProvider, DockRoute } from '@clinic-os/dock-sdk/react';
import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import { ui } from '../ui';

async function html(enabled: string[]): Promise<string> {
  const { prelude } = await prerender(
    <DockProvider docks={[ui]} enabled={enabled}>
      <DockRoute path="/patient-portal" />
    </DockProvider>,
  );
  return new Response(prelude).text();
}

describe('patient-portal ui', () => {
  it('shows the LockedFeatureCard when the clinic lacks the dock', async () => {
    const out = await html([]);
    expect(out).toContain('Patient Portal is not active');
    expect(out).not.toContain('data-dock-page');
  });

  it('lazy-loads the page when the dock is enabled', async () => {
    const out = await html(['patient-portal']);
    expect(out).toContain('data-dock-page="patient-portal"');
  });
});
