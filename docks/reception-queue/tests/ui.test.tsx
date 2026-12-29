import { DockProvider, DockRoute } from '@clinic-os/dock-sdk/react';
import { CONSENT_NOTICES } from '@clinic-os/schemas';
import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import { ui } from '../ui';
import { ReceptionQueueDesk } from '../ui/ReceptionQueuePage';
import type { ReceptionStateDto } from '../ui/types';

async function html(enabled: string[]): Promise<string> {
  const { prelude } = await prerender(
    <DockProvider docks={[ui]} enabled={enabled}>
      <DockRoute path="/reception-queue" />
    </DockProvider>,
  );
  return new Response(prelude).text();
}

const sampleState: ReceptionStateDto = {
  settings: {
    default_fee_inr: 500,
    token_prefix: 'A',
    require_ambient_consent: true,
  },
  doctors: [{ id: '00000000-0000-4000-8000-00000000d001', name: 'Dr. Sharma' }],
  in_cabin: [
    {
      encounter_id: '00000000-0000-4000-8000-00000000e001',
      patient_id: '00000000-0000-4000-8000-00000000p001',
      doctor_id: '00000000-0000-4000-8000-00000000d001',
      token_number: 12,
      status: 'in_consult',
      queue_position: null,
      vitals: {},
      created_at: new Date().toISOString(),
      patient_name: 'Ramesh Verma',
      patient_age_years: 48,
      patient_sex: 'male',
      patient_phone: '+919000000001',
      allergies: [],
      fee_status: 'upi',
      fee_amount_paise: 50000,
      consent_ambient: true,
      consent_whatsapp: true,
      consent_language: 'en',
    },
  ],
  waiting: [
    {
      encounter_id: '00000000-0000-4000-8000-00000000e002',
      patient_id: '00000000-0000-4000-8000-00000000p002',
      doctor_id: '00000000-0000-4000-8000-00000000d001',
      token_number: 13,
      status: 'waiting',
      queue_position: 0,
      vitals: { pulse_bpm: 84 },
      created_at: new Date().toISOString(),
      patient_name: 'Sunita Deshmukh',
      patient_age_years: 58,
      patient_sex: 'female',
      patient_phone: '+919000000002',
      allergies: [],
      fee_status: 'cash',
      fee_amount_paise: 50000,
      consent_ambient: true,
      consent_whatsapp: false,
      consent_language: 'en',
    },
  ],
  print_tray: [
    {
      prescription_id: '00000000-0000-4000-8000-00000000r001',
      encounter_id: '00000000-0000-4000-8000-00000000e003',
      patient_id: '00000000-0000-4000-8000-00000000p003',
      patient_name: 'Meena Devi',
      patient_age_years: 63,
      patient_sex: 'female',
      patient_phone: '+919000000003',
      approved_at: new Date().toISOString(),
      medication_count: 3,
      tray_status: 'ready',
      printed_at: null,
      whatsapp_sent_at: null,
      whatsapp_consent_granted: true,
      structured_rx: { medications: [] },
    },
  ],
  stats: { total_waiting: 1, in_cabin_count: 1, avg_wait_minutes: 4 },
};

describe('reception-queue ui', () => {
  it('shows the LockedFeatureCard when the clinic lacks the dock', async () => {
    const out = await html([]);
    expect(out).toContain('Reception Queue is not active');
    expect(out).not.toContain('data-dock-page');
  });

  it('lazy-loads the page when the dock is enabled', async () => {
    const out = await html(['reception-queue']);
    expect(out).toContain('data-dock-page="reception-queue"');
  });

  it('renders the new token form beside one list, with consent unticked and no icons', async () => {
    const { prelude } = await prerender(
      <DockProvider docks={[ui]} enabled={['reception-queue']}>
        <ReceptionQueueDesk initialState={sampleState} skipInitialFetch />
      </DockProvider>,
    );
    const out = await new Response(prelude).text();
    expect(out).toContain('New token');
    expect(out).toContain('Ramesh Verma');
    expect(out).toContain('A-12');
    expect(out).toContain('<p>With <!-- -->Dr. Sharma');
    expect(out).toContain('Sunita Deshmukh');
    expect(out).toContain('A-13');
    expect(out).toContain('Cash ₹500');
    expect(out).toContain('Call next');
    expect(out).toContain('1 to print');
    expect(out).toContain(CONSENT_NOTICES.en.ambient_recording);
    expect(out).toContain(CONSENT_NOTICES.en.whatsapp_rx);
    // Both questions start open.
    expect(out.match(/aria-checked="false"[^>]*>(Agrees|Says no)</g)).toHaveLength(4);
    expect(out.match(/No answer yet\. This counts as not agreed\./g)).toHaveLength(1);
    expect(out).not.toContain('<svg');
    expect(out).not.toContain('material-symbols-outlined');
    expect(out).not.toContain('slot:');
  });

  it('shows optional Include GST toggle and live CGST/SGST breakdown when Billing exposes GST', async () => {
    const { prelude } = await prerender(
      <DockProvider docks={[ui]} enabled={['reception-queue', 'billing']}>
        <ReceptionQueueDesk
          initialState={{
            ...sampleState,
            billing_gst: {
              enabled: true,
              defaultGstBps: 1800,
              gstMode: 'exclusive',
              clinicGstin: '',
            },
          }}
          skipInitialFetch
        />
      </DockProvider>,
    );
    const out = await new Response(prelude).text();
    expect(out).toContain('Include GST');
    expect(out).toContain('CGST');
    expect(out).toContain('SGST');
    expect(out).toContain('Total <!-- -->₹590');
    expect(out).not.toContain('<svg');
  });

  it('shows patient_code and doctor cabin when provided', async () => {
    const { prelude } = await prerender(
      <DockProvider docks={[ui]} enabled={['reception-queue']}>
        <ReceptionQueueDesk
          initialState={{
            ...sampleState,
            doctors: [
              { id: '00000000-0000-4000-8000-00000000d001', name: 'Dr. Sharma', cabin: 'Cabin 2' },
            ],
            in_cabin: sampleState.in_cabin.map((item) => ({ ...item, patient_code: 'SHC-0012' })),
            waiting: sampleState.waiting.map((item) => ({ ...item, patient_code: 'SHC-0013' })),
          }}
          skipInitialFetch
        />
      </DockProvider>,
    );
    const out = await new Response(prelude).text();
    expect(out).toContain('ID: SHC-0012');
    expect(out).toContain('ID: SHC-0013');
    expect(out).toContain('Dr. Sharma · Cabin 2');
    expect(out).not.toContain('<svg');
  });
});
