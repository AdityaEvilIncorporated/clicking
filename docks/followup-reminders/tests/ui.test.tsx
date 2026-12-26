import { DockProvider, DockRoute, DockSlot } from '@clinic-os/dock-sdk/react';
import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import type { ReminderQueueItem } from '../api/schemas';
import { ui } from '../ui';
import FollowupRemindersPage from '../ui/FollowupRemindersPage';
import PatientProfileTabSlot from '../ui/PatientProfileTabSlot';

async function renderNode(node: React.ReactNode): Promise<string> {
  const { prelude } = await prerender(node);
  return new Response(prelude).text();
}

const sampleItem: ReminderQueueItem = {
  id: '00000000-0000-4000-8000-00000000f041',
  clinic_id: '00000000-0000-4000-8000-00000000f0c1',
  patient_id: '00000000-0000-4000-8000-00000000f011',
  patient_name: 'Ramesh Verma',
  patient_phone_masked: '•••• 4821',
  encounter_id: null,
  prescription_id: null,
  due_date: '2026-12-21',
  language: 'en',
  status: 'pending',
  channel: 'wa_me',
  consent_granted: true,
  is_overdue: false,
  message_preview:
    'Reminder from Asha Clinic: Your follow-up visit is scheduled for 21-12-2026. Please contact reception if you need to reschedule.',
  sent_at: null,
  sent_by: null,
  created_at: '2026-12-20T05:00:00.000Z',
};

describe('followup-reminders ui', () => {
  it('shows the LockedFeatureCard when the clinic lacks the dock', async () => {
    const out = await renderNode(
      <DockProvider docks={[ui]} enabled={[]}>
        <DockRoute path="/followup-reminders" />
      </DockProvider>,
    );
    expect(out).toContain('Follow-up Reminders is not active');
    expect(out).not.toContain('data-dock-page');
  });

  it('lazy-loads the page when enabled with zero clutter or external CDNs', async () => {
    const out = await renderNode(
      <DockProvider docks={[ui]} enabled={['followup-reminders']}>
        <DockRoute path="/followup-reminders" />
      </DockProvider>,
    );
    expect(out).toContain('data-dock-page="followup-reminders"');
    expect(out).toContain('Due Today');
    expect(out).toContain('Upcoming');
    expect(out).toContain('Sent');
    expect(out).not.toContain('slot:');
    expect(out).not.toContain('fonts.googleapis.com');
    expect(out).not.toContain('material-symbols-outlined');
  });

  it('renders single-language EN and HI reminder previews without mixing languages', async () => {
    const enHtml = await renderNode(
      <FollowupRemindersPage
        clinicName="Asha Clinic"
        initialItems={[sampleItem]}
        initialCounts={{ due: 1, upcoming: 0, sent: 0, skipped: 0, all: 1 }}
        initialLanguage="en"
        initialToday="2026-12-21"
        skipInitialFetch
      />,
    );
    expect(enHtml).toContain('Ramesh Verma');
    expect(enHtml).toContain('WhatsApp Consent');
    expect(enHtml).toContain('Send WhatsApp');
    expect(enHtml).toContain('Mark Done');
    const enPreviewMatch = /data-reminder-preview="[^"]+"[^>]*>([^<]+)<\/p>/.exec(enHtml);
    expect(enPreviewMatch?.[1]).toBeTruthy();
    expect(/[\u0900-\u097F]/.test(enPreviewMatch?.[1] ?? '')).toBe(false);

    const hiHtml = await renderNode(
      <FollowupRemindersPage
        clinicName="Asha Clinic"
        initialItems={[{ ...sampleItem, consent_granted: false }]}
        initialCounts={{ due: 1, upcoming: 0, sent: 0, skipped: 0, all: 1 }}
        initialLanguage="hi"
        initialToday="2026-12-21"
        skipInitialFetch
      />,
    );
    expect(hiHtml).toContain('आज देय');
    expect(hiHtml).toContain('सहमति नहीं');
    const hiPreviewMatch = /data-reminder-preview="[^"]+"[^>]*>([^<]+)<\/p>/.exec(hiHtml);
    expect(hiPreviewMatch?.[1]).toBeTruthy();
    expect(/[\u0900-\u097F]/.test(hiPreviewMatch?.[1] ?? '')).toBe(true);
    expect(/[A-Za-z]/.test(hiPreviewMatch?.[1] ?? '')).toBe(false);
  });

  it('fills patient.profile.tab and reception.side-panel slots only when enabled', async () => {
    const enabledPatient = await renderNode(
      <DockProvider docks={[ui]} enabled={['followup-reminders']}>
        <DockSlot name="patient.profile.tab" />
      </DockProvider>,
    );
    expect(enabledPatient).toContain('data-followup-patient-tab-slot');
    expect(enabledPatient).not.toContain('slot:');

    const enabledReception = await renderNode(
      <DockProvider docks={[ui]} enabled={['followup-reminders']}>
        <DockSlot name="reception.side-panel" />
      </DockProvider>,
    );
    expect(enabledReception).toContain('data-followup-reception-slot');
    expect(enabledReception).not.toContain('slot:');

    const disabledPatient = await renderNode(
      <DockProvider docks={[ui]} enabled={[]}>
        <DockSlot name="patient.profile.tab" />
      </DockProvider>,
    );
    expect(disabledPatient).toBe('');

    const disabledReception = await renderNode(
      <DockProvider docks={[ui]} enabled={[]}>
        <DockSlot name="reception.side-panel" />
      </DockProvider>,
    );
    expect(disabledReception).toBe('');
  });

  it('renders tracking KPIs, Overdue tab, Returned badge, and actions on sent items', async () => {
    const out = await renderNode(
      <FollowupRemindersPage
        clinicName="Asha Clinic"
        initialItems={[
          {
            ...sampleItem,
            id: '00000000-0000-4000-8000-00000000f042',
            status: 'sent',
            due_date: '2026-12-18',
            is_overdue: true,
            days_overdue: 3,
            reason: 'Sugar review',
            contact_attempts: 2,
            last_outcome: 'no_answer',
          },
          {
            ...sampleItem,
            id: '00000000-0000-4000-8000-00000000f043',
            status: 'completed',
            returned_at: '2026-12-21T07:00:00.000Z',
          },
        ]}
        initialCounts={{ due: 1, overdue: 1, upcoming: 0, sent: 1, skipped: 1, all: 2 }}
        initialTracking={{
          due_today: 1,
          overdue: 1,
          awaiting_return: 0,
          returned_30d: 1,
          total_due_30d: 2,
          return_rate_pct: 50,
        }}
        initialFilter="overdue"
        initialLanguage="en"
        initialToday="2026-12-21"
        skipInitialFetch
      />,
    );
    expect(out).toContain('followup-tracking-strip');
    expect(out).toContain('Overdue / Missed');
    expect(out).toContain('30d Return Rate');
    expect(out).toContain('50%');
    expect(out).toContain('Sugar review');
    expect(out).toContain('3 days late');
    expect(out).toContain('2 attempts');
    expect(out).toContain('No answer');
    expect(out).toContain('Send again');
    expect(out).toContain('Returned on 21 Dec');
    expect(out).toContain(`/patients/${sampleItem.patient_id}`);
  });

  it('keeps PatientProfileTabSlot strictly English even for Hindi-consent items', async () => {
    const out = await renderNode(
      <PatientProfileTabSlot
        patientId={sampleItem.patient_id}
        skipInitialFetch
        initialItems={[
          {
            ...sampleItem,
            language: 'hi',
            status: 'completed',
            due_date: '2026-12-21',
            returned_at: '2026-12-21T07:00:00.000Z',
          },
        ]}
      />,
    );
    expect(out).toContain('Returned on 21 Dec');
    expect(/[\u0900-\u097F]/.test(out)).toBe(false);
  });
});
