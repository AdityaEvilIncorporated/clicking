import { DockProvider, DockRoute, DockSlot } from '@clinic-os/dock-sdk/react';
import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import { ui } from '../ui';
import AmbientScribeSlot from '../ui/AmbientScribeSlot';

async function renderNode(node: React.ReactNode): Promise<string> {
  const { prelude } = await prerender(node);
  return new Response(prelude).text();
}

async function html(enabled: string[]): Promise<string> {
  return renderNode(
    <DockProvider docks={[ui]} enabled={enabled}>
      <DockRoute path="/ambient-scribe" />
    </DockProvider>,
  );
}

describe('ambient-scribe ui', () => {
  it('shows the LockedFeatureCard when the clinic lacks the dock', async () => {
    const out = await html([]);
    expect(out).toContain('Ambient scribe is not active');
    expect(out).not.toContain('data-dock-page');
  });

  it('lazy-loads the page when the dock is enabled', async () => {
    const out = await html(['ambient-scribe']);
    expect(out).toContain('data-dock-page="ambient-scribe"');
  });

  it('renders AmbientScribeSlot cleanly with encounterId and returns null without encounterId', async () => {
    expect(AmbientScribeSlot({})).toBeNull();
    expect(AmbientScribeSlot({ encounterId: '' })).toBeNull();

    const directHtml = await renderNode(<AmbientScribeSlot encounterId="enc-1" />);
    expect(directHtml).toContain('data-scribe-phase="idle"');

    const slotEnabled = await renderNode(
      <DockProvider docks={[ui]} enabled={['ambient-scribe']}>
        <DockSlot name="consult.capture" props={{ encounterId: 'enc-1' }} />
      </DockProvider>,
    );
    expect(slotEnabled).toContain('data-scribe-phase="idle"');

    const slotNoEncounter = await renderNode(
      <DockProvider docks={[ui]} enabled={['ambient-scribe']}>
        <DockSlot name="consult.capture" />
      </DockProvider>,
    );
    expect(slotNoEncounter.replace(/<!--.*?-->/g, '')).toBe('');
    expect(slotNoEncounter).not.toContain('data-scribe-phase');

    const slotDisabled = await renderNode(
      <DockProvider docks={[ui]} enabled={[]}>
        <DockSlot name="consult.capture" props={{ encounterId: 'enc-1' }} />
      </DockProvider>,
    );
    expect(slotDisabled).toBe('');
  });
});
