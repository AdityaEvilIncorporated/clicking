import { DockProvider, DockRoute, DockSlot } from '@clinic-os/dock-sdk/react';
import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import type { VitalsEntryRecord } from '../api/schemas';
import { ui } from '../ui';
import ConsultActionsSlot from '../ui/ConsultActionsSlot';
import PatientProfileTabSlot from '../ui/PatientProfileTabSlot';
import ReceptionSidePanelSlot from '../ui/ReceptionSidePanelSlot';
import { VitalsPanelPage } from '../ui/VitalsPanelPage';

async function renderNode(node: React.ReactNode): Promise<string> {
  const { prelude } = await prerender(node);
  return new Response(prelude).text();
}

const CLINIC = '00000000-0000-4000-8000-0000000000a1';
const PATIENT = '00000000-0000-4000-8000-000000001001';
const ENCOUNTER = '00000000-0000-4000-8000-000000002001';

const sampleEntries: VitalsEntryRecord[] = [
  {
    id: '00000000-0000-4000-8000-000000003001',
    clinic_id: CLINIC,
    patient_id: PATIENT,
    encounter_id: ENCOUNTER,
    bp_sys: 120,
    bp_dia: 80,
    temp_f: 98.6,
    weight_kg: 18.5,
    pulse: 92,
    spo2: 99,
    height_cm: 108,
    recorded_by: null,
    recorded_at: '2026-12-21T08:00:00.000Z',
  },
];

describe('vitals-panel ui', () => {
  it('shows LockedFeatureCard when the clinic lacks the dock', async () => {
    const out = await renderNode(
      <DockProvider docks={[ui]} enabled={[]}>
        <DockRoute path="/vitals-panel" />
      </DockProvider>,
    );
    expect(out).toContain('Vitals panel is not active');
    expect(out).not.toContain('data-dock-page');
  });

  it('lazy-loads the standalone page when enabled with zero clutter or CDN links', async () => {
    const out = await renderNode(
      <DockProvider docks={[ui]} enabled={['vitals-panel']}>
        <DockRoute path="/vitals-panel" />
      </DockProvider>,
    );
    expect(out).toContain('data-dock-page="vitals-panel"');
    expect(out).toContain('Vitals Panel');
    expect(out).not.toContain('slot:');
    expect(out).not.toContain('fonts.googleapis.com');
    expect(out).not.toContain('material-symbols-outlined');
  });

  it('renders longitudinal vitals table and inline SVG sparklines on the page', async () => {
    const out = await renderNode(
      <VitalsPanelPage
        initialPatients={[
          { id: PATIENT, full_name: 'Test Child', age_years: 5, sex: 'male', weight_kg: 18.5 },
        ]}
        initialPatientId={PATIENT}
        initialEntries={sampleEntries}
        initialWeightKg={18.5}
        skipInitialFetch
      />,
    );
    expect(out).toContain('Longitudinal Vitals (1)');
    expect(out).toContain('120/80');
    expect(out).toContain('18.5 kg');
    expect(out).toContain('BMI 15.9');
    expect(out).toContain('<polyline');
  });

  it('fills patient.profile.tab, reception.side-panel, and consult.actions slots when enabled and renders nothing when disabled', async () => {
    const enabledTab = await renderNode(
      <DockProvider docks={[ui]} enabled={['vitals-panel']}>
        <DockSlot
          name="patient.profile.tab"
          props={{ patientId: PATIENT, initialEntries: sampleEntries, skipInitialFetch: true }}
        />
      </DockProvider>,
    );
    expect(enabledTab).toContain('data-vitals-patient-tab-slot');
    expect(enabledTab).toContain('Longitudinal Vitals');
    expect(enabledTab).toContain('<polyline');
    expect(enabledTab).not.toContain('slot:');

    const enabledReception = await renderNode(
      <DockProvider docks={[ui]} enabled={['vitals-panel']}>
        <DockSlot
          name="reception.side-panel"
          props={{ patientId: PATIENT, encounterId: ENCOUNTER, skipInitialFetch: true }}
        />
      </DockProvider>,
    );
    expect(enabledReception).toContain('data-vitals-reception-slot');
    expect(enabledReception).toContain('Front-Desk Vitals Triage');
    expect(enabledReception).not.toContain('slot:');

    const enabledConsult = await renderNode(
      <DockProvider docks={[ui]} enabled={['vitals-panel']}>
        <DockSlot
          name="consult.actions"
          props={{
            encounterId: ENCOUNTER,
            patientId: PATIENT,
            skipInitialFetch: true,
            initialSummary: {
              patient_id: PATIENT,
              patient_weight_kg: 18.5,
              age_years: 5,
              latest: sampleEntries[0] ?? null,
            },
          }}
        />
      </DockProvider>,
    );
    expect(enabledConsult).toContain('data-vitals-consult-slot');
    expect(enabledConsult).toContain('Vitals Summary');
    expect(enabledConsult).toContain('Sync Weight');
    expect(enabledConsult).not.toContain('slot:');

    for (const slotName of ['patient.profile.tab', 'reception.side-panel', 'consult.actions']) {
      const disabled = await renderNode(
        <DockProvider docks={[ui]} enabled={[]}>
          <DockSlot name={slotName} />
        </DockProvider>,
      );
      expect(disabled).toBe('');
    }
  });

  it('flags missing pediatric weight in consult.actions slot', async () => {
    const out = await renderNode(
      <ConsultActionsSlot
        encounterId={ENCOUNTER}
        patientId={PATIENT}
        skipInitialFetch
        initialSummary={{
          patient_id: PATIENT,
          patient_weight_kg: null,
          age_years: 6,
          latest: null,
        }}
      />,
    );
    expect(out).toContain('Pediatric weight needed');
    expect(out).toContain('Sync Weight');
  });

  it('renders patient.profile.tab and reception.sidePanel directly without errors', async () => {
    const tabHtml = await renderNode(
      <PatientProfileTabSlot patientId={PATIENT} initialEntries={sampleEntries} skipInitialFetch />,
    );
    expect(tabHtml).toContain('120/80');

    const recHtml = await renderNode(
      <ReceptionSidePanelSlot patientId={PATIENT} skipInitialFetch />,
    );
    expect(recHtml).toContain('Save Triage Vitals');
  });
});
