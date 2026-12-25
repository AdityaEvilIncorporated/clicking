import { DockProvider, DockRoute, DockSlot } from '@clinic-os/dock-sdk/react';
import { prerender } from 'react-dom/static';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '../ui';
import AmbientScribeSlot from '../ui/AmbientScribeSlot';
import { CONNECTION_LOST_HI, draftMedicineCount, FALLBACK_TEXT } from '../ui/AmbientScribeRecorder';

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
  afterEach(() => vi.unstubAllGlobals());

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

  it('says so, with no button, when the browser can not record WebM (T-125)', async () => {
    const browser = (supported: boolean) => {
      vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => undefined } });
      vi.stubGlobal(
        'MediaRecorder',
        Object.assign(function MediaRecorder() {}, { isTypeSupported: () => supported }),
      );
      return renderNode(<AmbientScribeSlot encounterId="enc-1" />);
    };
    const old = await browser(false);
    expect(old).toContain(FALLBACK_TEXT.unsupported);
    expect(old).not.toContain('Start Recording');
    const current = await browser(true);
    expect(current).toContain('Start Recording');
    expect(current).not.toContain(FALLBACK_TEXT.unsupported);
  });

  it('has a clear message for every way the server can refuse a recording', () => {
    expect(FALLBACK_TEXT.consent_required).toContain('has not agreed to voice recording');
    expect(FALLBACK_TEXT.connection_lost).toContain('Start a new recording or type');
    expect(CONNECTION_LOST_HI).toContain('रिकॉर्डिंग मिटा दी गई');
    // Quick Dictation needs the same consent, so it is not offered here.
    expect(FALLBACK_TEXT.consent_required).not.toContain('Quick Dictation');
    expect(FALLBACK_TEXT.scribe_not_live).toContain('not turned on for this clinic');
    expect(FALLBACK_TEXT.google_limit_reached).toContain('monthly voice limit');
    expect(FALLBACK_TEXT.role_not_allowed).toContain('Only a doctor or the clinic owner');
  });

  it('counts medicines for both ScribeDraft (draft.rx.medications) and RxDraft (draft.medications)', () => {
    expect(draftMedicineCount(null)).toBe(0);
    expect(draftMedicineCount({ medications: [{ brand: 'Dolo 650' }] })).toBe(1);
    expect(
      draftMedicineCount({
        version: 1,
        rx: { medications: [{ brand: 'Dolo 650' }, { brand: 'Pan 40' }] },
      }),
    ).toBe(2);
    expect(draftMedicineCount({ version: 1, rx: { medications: [] } })).toBe(0);
  });
});
