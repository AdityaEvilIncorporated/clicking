import { DockProvider, DockRoute } from '@clinic-os/dock-sdk/react';
import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import { ui } from '../ui';

async function html(enabled: string[]): Promise<string> {
  const { prelude } = await prerender(
    <DockProvider docks={[ui]} enabled={enabled}>
      <DockRoute path="/tv-board" />
    </DockProvider>,
  );
  return new Response(prelude).text();
}

describe('tv-board ui', () => {
  it('shows the LockedFeatureCard when the clinic lacks the dock', async () => {
    const out = await html([]);
    expect(out).toContain('Waiting Room TV is not active');
    expect(out).not.toContain('data-dock-page');
  });

  it('lazy-loads the Waiting Room TV management page when enabled', async () => {
    const out = await html(['tv-board']);
    expect(out).toContain('data-dock-page="tv-board"');
    expect(out).toContain('Pair New TV Screen');
    expect(out).toContain('Show patient first name');
  });
});
