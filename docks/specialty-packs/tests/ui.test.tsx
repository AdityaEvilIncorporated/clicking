import { DockProvider, DockRoute } from '@clinic-os/dock-sdk/react';
import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import { ui } from '../ui';

async function html(enabled: string[]): Promise<string> {
  const { prelude } = await prerender(
    <DockProvider docks={[ui]} enabled={enabled}>
      <DockRoute path="/specialty-packs" />
    </DockProvider>,
  );
  return new Response(prelude).text();
}

describe('specialty-packs ui', () => {
  it('shows the LockedFeatureCard when the clinic lacks the dock', async () => {
    const out = await html([]);
    expect(out).toContain('Specialty Packs is not active');
    expect(out).not.toContain('data-dock-page');
  });

  it('lazy-loads the page when the dock is enabled', async () => {
    const out = await html(['specialty-packs']);
    expect(out).toContain('data-dock-page="specialty-packs"');
  });
});
