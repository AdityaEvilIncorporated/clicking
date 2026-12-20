import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RxDraftSchema } from '@clinic-os/schemas';
import { App } from './App';
import { AuthOnboardingPage } from './pages/AuthOnboardingPage';
import { ROLEPLAY_SCENARIOS } from './pages/DevRecorderPage';
import { PatientsPage } from './pages/PatientsPage';
import { ReceptionPage } from './pages/ReceptionPage';
import { SettingsPage } from './pages/SettingsPage';

describe('web App', () => {
  it('renders the hello heading on /', () => {
    expect(renderToString(<App />)).toContain('Hello from web');
  });

  it('renders the /login and /onboarding flows matching Stitch a1', () => {
    const loginHtml = renderToString(<AuthOnboardingPage initialStep={0} skipSessionCheck />);
    expect(loginHtml).toContain('Calm, 60-second clinic setup.');
    expect(loginHtml).toContain('Sign in');
    expect(loginHtml).toContain('6-Digit Verification Code');

    const step1Html = renderToString(<AuthOnboardingPage initialStep={1} skipSessionCheck />);
    expect(step1Html).toContain('Tell us about your clinic');
    expect(step1Html).toContain('Practice Type');

    const step3Html = renderToString(<AuthOnboardingPage initialStep={3} skipSessionCheck />);
    expect(step3Html).toContain('Your prescription stationery');
    expect(step3Html).toContain('Dolo 650 Tab');
    expect(step3Html).toContain('Open My Clinic');
  });

  it('renders /reception with empty queue state', () => {
    const html = renderToString(
      <ReceptionPage
        initialState={{
          ok: true,
          role: 'owner',
          clinic: {
            id: '00000000-0000-4000-8000-0000000000a1',
            name: 'Test Clinic Alpha',
            slug: 'test-clinic-alpha',
            city: 'Bengaluru',
            state: 'Karnataka',
            data_region: 'ap-mumbai-1',
          },
          settings: {
            practice_type: 'solo',
            phone: '+919000012345',
            letterhead: {
              mode: 'blank',
              paper_size: 'A4',
              top_margin_mm: 28,
              bottom_margin_mm: 24,
            },
          },
          queueCount: 0,
        }}
      />,
    );
    expect(html).toContain('Test Clinic Alpha');
    expect(html).toContain('No patients waiting');
    expect(html).toContain('2FA Security');
  });

  it('renders /patients and /patients/:id longitudinal chart matching Stitch a4', () => {
    const patientId = '00000000-0000-4000-8000-0000000000p1';
    const html = renderToString(
      <PatientsPage
        selectedPatientId={patientId}
        initialData={{
          clinicName: 'Test Clinic Alpha',
          patients: [
            {
              id: patientId,
              clinic_id: '00000000-0000-4000-8000-0000000000a1',
              phone: '+919000044120',
              full_name: 'Test Patient Alpha',
              age_years: 48,
              sex: 'male',
              weight_kg: 72,
              abha_number: null,
              allergies: [{ substance: 'Penicillin', reaction: 'Rash', severity: 'severe' }],
              created_at: '2026-12-19T10:00:00.000Z',
              last_visit_at: '2026-12-19T10:00:00.000Z',
              family_count: 2,
            },
          ],
          detail: {
            patient: {
              id: patientId,
              clinic_id: '00000000-0000-4000-8000-0000000000a1',
              phone: '+919000044120',
              full_name: 'Test Patient Alpha',
              age_years: 48,
              sex: 'male',
              weight_kg: 72,
              abha_number: null,
              allergies: [{ substance: 'Penicillin', reaction: 'Rash', severity: 'severe' }],
              created_at: '2026-12-19T10:00:00.000Z',
            },
            familyMembers: [],
            consents: [],
            encounters: [
              {
                id: '00000000-0000-4000-8000-0000000000e1',
                doctor_id: null,
                token_number: 1,
                status: 'completed',
                vitals: { bp_sys: 130, pulse: 78 },
                created_at: '2026-12-19T10:00:00.000Z',
              },
            ],
            prescriptions: [
              {
                id: '00000000-0000-4000-8000-0000000000r1',
                encounter_id: '00000000-0000-4000-8000-0000000000e1',
                version: 1,
                status: 'approved',
                structured_rx: {
                  audio_quality: null,
                  chief_complaints: [],
                  diagnosis: [{ text: 'Viral Fever', certainty: 'confirmed', source_quote: null, confidence: null }],
                  medications: [
                    {
                      brand: 'Dolo 650',
                      generic_salt: 'Paracetamol 650 mg',
                      dose: '1 tablet',
                      frequency: '1-1-1',
                      duration: { value: 5, unit: 'days' },
                      route: 'oral',
                      instructions: 'after food',
                      source_quote: null,
                      confidence: null,
                    },
                  ],
                  investigations: [],
                  advice: [],
                  follow_up: null,
                  prior_meds_mentioned_not_prescribed: [],
                },
                approved_at: '2026-12-19T10:15:00.000Z',
                approved_by: '00000000-0000-4000-8000-0000000001a1',
                created_at: '2026-12-19T10:05:00.000Z',
              },
            ],
          },
        }}
      />,
    );
    expect(html).toContain('Test Patient Alpha');
    expect(html).toContain('Allergy: Penicillin');
    expect(html).toContain('Viral Fever');
    expect(html).toContain('Dolo 650');
    expect(html).toContain('Add to Queue');
    expect(html).toContain('Repeat Rx');
  });

  it('renders /settings letterhead calibrator and audit log matching Stitch a11', () => {
    const baseSettings = {
      ok: true as const,
      role: 'owner' as const,
      clinic: {
        id: '00000000-0000-4000-8000-0000000000a1',
        name: 'Test Clinic Alpha',
        slug: 'test-clinic-alpha',
        city: 'Bengaluru',
        state: 'Karnataka',
        data_region: 'ap-mumbai-1' as const,
      },
      settings: {
        practice_type: 'solo' as const,
        phone: '+919000012345',
        letterhead: {
          mode: 'preprinted' as const,
          paper_size: 'A4' as const,
          top_margin_mm: 42,
          bottom_margin_mm: 24,
          left_margin_mm: 16,
        },
        owner_doctor_profile: null,
        updated_at: null,
      },
      members: [],
      invites: [],
    };
    const letterheadHtml = renderToString(<SettingsPage initialState={{ settings: baseSettings }} />);
    expect(letterheadHtml).toContain('Letterhead Calibrator');
    expect(letterheadHtml).toContain('42 mm');
    expect(letterheadHtml).toContain('Test Print');

    const auditHtml = renderToString(
      <SettingsPage
        initialTab="audit"
        initialState={{
          settings: baseSettings,
          auditLogs: [
            {
              id: '00000000-0000-4000-8000-0000000000l1',
              actor_user_id: '00000000-0000-4000-8000-0000000001a1',
              actor_label: 'Test Owner A',
              actor_role: 'owner',
              action: 'clinic.settings_updated',
              entity_type: 'clinic',
              entity_id: '00000000-0000-4000-8000-0000000000a1',
              metadata: { sections: 'letterhead' },
              occurred_at: '2026-12-19T10:00:00.000Z',
            },
          ],
        }}
      />,
    );
    expect(auditHtml).toContain('Audit Log');
    expect(auditHtml).toContain('clinic.settings_updated');
    expect(auditHtml).toContain('Test Owner A');
  });

  it('renders the /ui-kit demo page with all kit sections', () => {
    const html = renderToString(<App initialPath="/ui-kit" />);
    expect(html).toContain('States, Motion &amp; Loading Kit');
    expect(html).toContain('Active Recording Bar');
    expect(html).toContain('Approve Micro-Feedback');
    expect(html).toContain('AI Extracting Skeleton');
    expect(html).toContain('Queue &amp; Patients Skeleton');
    expect(html).toContain('Offline Hairline Bar');
    expect(html).toContain('Mini Pharmacy is not active');
    expect(html).toContain('No patients waiting');
    expect(html).toContain('Microphone access blocked');
    expect(html).toContain('Live Clinic Sidebar Preview');
    expect(html).toContain('Table Skeleton');
    expect(html).toContain('App Cold Boot');
    expect(html).not.toContain('material-symbols-outlined');
  });

  it('renders /dev/recorder only when devMode is enabled and ships valid RxDraft scenarios', () => {
    const devHtml = renderToString(<App initialPath="/dev/recorder" devMode={true} />);
    expect(devHtml).toContain('T-012 Hinglish Role-Play Recorder');
    expect(devHtml).toContain('DEV-ONLY');

    const prodHtml = renderToString(<App initialPath="/dev/recorder" devMode={false} />);
    expect(prodHtml).not.toContain('T-012 Hinglish Role-Play Recorder');
    expect(prodHtml).toContain('Hello from web');

    expect(ROLEPLAY_SCENARIOS).toHaveLength(10);
    for (const sc of ROLEPLAY_SCENARIOS) {
      expect(() => RxDraftSchema.parse(sc.expected)).not.toThrow();
    }
  });
});
