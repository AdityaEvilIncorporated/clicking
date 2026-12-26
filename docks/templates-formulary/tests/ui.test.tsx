import { DockProvider, DockRoute, DockSlot } from '@clinic-os/dock-sdk/react';
import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import type { FormularyItem, TemplateRecord } from '../api/schemas';
import { ui } from '../ui';
import { TemplatesFormularyPage } from '../ui/TemplatesFormularyPage';
import { UploadMedicinesDialog } from '../ui/UploadMedicinesDialog';

async function renderNode(node: React.ReactNode): Promise<string> {
  const { prelude } = await prerender(node);
  return new Response(prelude).text();
}

const sampleTemplates: TemplateRecord[] = [
  {
    id: '00000000-0000-4000-8000-000000001001',
    clinic_id: '00000000-0000-4000-8000-0000000000a1',
    created_by: null,
    name: 'Viral Fever',
    tag: 'General',
    chief_complaints: ['Fever'],
    diagnosis: ['Viral Fever'],
    advice: ['Steam & Hydration'],
    medications: [
      {
        brand: 'Dolo 650',
        generic_salt: 'Paracetamol 650 mg',
        dose: '1 tablet',
        frequency: '1-1-1',
        duration: { value: 5, unit: 'days' },
        route: 'oral',
        instructions: null,
      },
    ],
    follow_up: { after_days: 3, condition: 'If fever persists' },
    use_count: 18,
    last_used_at: null,
    created_at: '2026-12-21T00:00:00.000Z',
    updated_at: '2026-12-21T00:00:00.000Z',
  },
];

const sampleFormulary: FormularyItem[] = [
  {
    id: '00000000-0000-4000-8000-000000002001',
    drug_id: '00000000-0000-4000-8000-000000003001',
    brand_name: 'Dolo 650 Tab',
    generic_salt: 'Paracetamol 650 mg',
    strength: '650 mg',
    dosage_form: 'tablet',
    schedule: null,
    use_count: 412,
    last_used_at: null,
  },
];

describe('templates-formulary ui', () => {
  it('shows the LockedFeatureCard when the clinic lacks the dock', async () => {
    const out = await renderNode(
      <DockProvider docks={[ui]} enabled={[]}>
        <DockRoute path="/templates-formulary" />
      </DockProvider>,
    );
    expect(out).toContain('Templates and formulary is not active');
    expect(out).not.toContain('data-dock-page');
  });

  it('lazy-loads the standalone page when enabled with zero clutter or CDN links', async () => {
    const out = await renderNode(
      <DockProvider docks={[ui]} enabled={['templates-formulary']}>
        <DockRoute path="/templates-formulary" />
      </DockProvider>,
    );
    expect(out).toContain('data-dock-page="templates-formulary"');
    expect(out).toContain('Templates (0)');
    expect(out).toContain('My medicines (0)');
    expect(out).toContain('New template');
    expect(out).not.toContain('slot:');
    expect(out).not.toContain('fonts.googleapis.com');
    expect(out).not.toContain('material-symbols-outlined');
  });

  it('renders seeded protocol cards matching Stitch A5 layout', async () => {
    const out = await renderNode(
      <TemplatesFormularyPage
        initialTemplates={sampleTemplates}
        initialFormulary={sampleFormulary}
      />,
    );
    expect(out).toContain('Templates (1)');
    expect(out).toContain('My medicines (1)');
    expect(out).toContain('Viral Fever');
    expect(out).toContain('Dolo 650 (1-1-1 · 5d), Steam &amp; Hydration');
    expect(out).toContain('Edit');
    expect(out).toContain('Copy');
    expect(out).toContain('18×');
  });

  it('fills the consult.templates slot when enabled and renders nothing when disabled', async () => {
    const enabledHtml = await renderNode(
      <DockProvider docks={[ui]} enabled={['templates-formulary']}>
        <DockSlot name="consult.templates" />
      </DockProvider>,
    );
    expect(enabledHtml).toContain('data-consult-templates-slot');
    expect(enabledHtml).toContain('Your saved templates');
    expect(enabledHtml).not.toContain('slot:');

    const disabledHtml = await renderNode(
      <DockProvider docks={[ui]} enabled={[]}>
        <DockSlot name="consult.templates" />
      </DockProvider>,
    );
    expect(disabledHtml).toBe('');
  });

  it('renders the UploadMedicinesDialog using Soma words and sample download links', async () => {
    const out = await renderNode(
      <UploadMedicinesDialog open onClose={() => undefined} onSaved={() => undefined} />,
    );
    expect(out).toContain('Upload medicine list');
    expect(out).toContain('Sample CSV');
    expect(out).toContain('Sample Excel (.xlsx)');
    expect(out).toContain('Check file');
    expect(out).not.toContain('lucide');
    expect(out).not.toContain('fonts.googleapis.com');
  });
});
