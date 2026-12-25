import { DockProvider, DockRoute, DockSlot } from '@clinic-os/dock-sdk/react';
import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import { QuickDictateButton, ui } from '../ui';
import { errorMessageForCode } from '../ui/QuickDictateButton';

async function renderNode(node: React.ReactNode): Promise<string> {
  const { prelude } = await prerender(node);
  return new Response(prelude).text();
}

describe('quick-dictate ui', () => {
  it('shows the LockedFeatureCard when the clinic lacks the dock', async () => {
    const out = await renderNode(
      <DockProvider docks={[ui]} enabled={[]}>
        <DockRoute path="/quick-dictate" />
      </DockProvider>,
    );
    expect(out).toContain('Quick Dictation is not active');
    expect(out).not.toContain('data-dock-page');
  });

  it('lazy-loads the standalone page when the dock is enabled', async () => {
    const out = await renderNode(
      <DockProvider docks={[ui]} enabled={['quick-dictate']}>
        <DockRoute path="/quick-dictate" />
      </DockProvider>,
    );
    expect(out).toContain('data-dock-page="quick-dictate"');
    expect(out).toContain('Quick Dictation');
    expect(out).not.toContain('slot:');
  });

  it('fills the consult.dictate slot with props when enabled and renders nothing when disabled', async () => {
    const enabledHtml = await renderNode(
      <DockProvider docks={[ui]} enabled={['quick-dictate']}>
        <DockSlot
          name="consult.dictate"
          props={{ encounterId: '00000000-0000-4000-8000-0000000020a1' }}
        />
      </DockProvider>,
    );
    expect(enabledHtml).toContain('data-quick-dictate-slot');
    expect(enabledHtml).toContain('Quick Dictate');
    expect(enabledHtml).toContain('60s');
    expect(enabledHtml).not.toContain('disabled=""');
    expect(enabledHtml).not.toContain('slot:');

    const disabledHtml = await renderNode(
      <DockProvider docks={[ui]} enabled={[]}>
        <DockSlot name="consult.dictate" />
      </DockProvider>,
    );
    expect(disabledHtml).toBe('');
  });

  it('renders QuickDictateButton with accessible push-to-talk label and clamped 60s limit', async () => {
    const out = await renderNode(
      <QuickDictateButton encounterId="00000000-0000-4000-8000-0000000020a1" maxSeconds={90} />,
    );
    expect(out).toContain('Quick Dictate');
    expect(out).toContain('60s');
    expect(out).toContain('aria-label="Quick Dictate up to 60 seconds"');
    expect(out).not.toContain('disabled=""');
  });

  it('explains a refusal by the server', () => {
    expect(errorMessageForCode('consent_required')).toContain('has not agreed to voice recording');
    expect(errorMessageForCode('role_not_allowed')).toContain('Only a doctor or the clinic owner');
    expect(errorMessageForCode('google_limit_reached')).toContain('monthly voice limit');
  });

  it('disables QuickDictateButton when encounterId is missing', async () => {
    const out = await renderNode(<QuickDictateButton encounterId={null} />);
    expect(out).toContain('disabled=""');
  });
});
