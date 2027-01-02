import { DockProvider } from '@clinic-os/dock-sdk/react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RxDraftSchema } from '@clinic-os/schemas';
import { App } from './App';
import { webDocks } from './docks.gen';
import { safetyAlertKey, type ConsultWorkspaceDto } from './lib/consult-api';
import { AuthOnboardingPage } from './pages/AuthOnboardingPage';
import { ConsultPage } from './pages/ConsultPage';
import { ROLEPLAY_SCENARIOS } from './pages/DevRecorderPage';
import { DocksPlanPage } from './pages/DocksPlanPage';
import { OwnerOverviewPage } from './pages/OwnerOverviewPage';
import { PatientsPage } from './pages/PatientsPage';
import { ReceptionPage } from './pages/ReceptionPage';
import { SettingsPage } from './pages/SettingsPage';

describe('web App', () => {
  it('shows the opening screen on / while the role is looked up', () => {
    expect(renderToString(<App />)).toContain('Opening Soma');
  });

  it('keeps the sample dock away from a clinic', () => {
    const html = renderToString(
      <App initialPath="/hello-dock" devMode={false} enabledDocks={['hello-dock']} />,
    );
    expect(html).toContain('Opening Soma');
    expect(html).not.toContain('Hello dock');
  });

  it('renders the /login and /onboarding flows matching Stitch a1', () => {
    const loginHtml = renderToString(<AuthOnboardingPage initialStep={0} skipSessionCheck />);
    expect(loginHtml).toContain('Sign in');
    expect(loginHtml).toContain('6-digit code from the email');

    const step1Html = renderToString(<AuthOnboardingPage initialStep={1} skipSessionCheck />);
    expect(step1Html).toContain('Your clinic');
    expect(step1Html).toContain('Records are kept in');

    const step3Html = renderToString(<AuthOnboardingPage initialStep={3} skipSessionCheck />);
    expect(step3Html).toContain('Your letterhead');
    expect(step3Html).toContain('Dolo 650');
    expect(step3Html).toContain('Save my clinic');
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
    expect(html).toContain('No patients waiting');
    expect(html).toContain('Sign out');
  });

  it('renders /patients and /patients/:id longitudinal chart matching Stitch a4', () => {
    const patientId = '00000000-0000-4000-8000-0000000000p1';
    const html = renderToString(
      <PatientsPage
        selectedPatientId={patientId}
        initialData={{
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
                vitals: { bp_systolic: 130, bp_diastolic: 85, pulse_bpm: 78 },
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
                  diagnosis: [
                    {
                      text: 'Viral Fever',
                      certainty: 'confirmed',
                      source_quote: null,
                      confidence: null,
                    },
                  ],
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
    expect(html).toContain('Add to queue');
    expect(html).toContain('Repeat Rx');
  });

  it('renders the /settings letterhead and activity log sections', () => {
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
    const letterheadHtml = renderToString(
      <SettingsPage initialState={{ settings: baseSettings }} />,
    );
    expect(letterheadHtml).toContain('Letterhead');
    expect(letterheadHtml).toContain('42 mm');
    expect(letterheadHtml).toContain('Test print');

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
    expect(auditHtml).toContain('Activity log');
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
    expect(prodHtml).toContain('Opening Soma');

    expect(ROLEPLAY_SCENARIOS).toHaveLength(10);
    for (const sc of ROLEPLAY_SCENARIOS) {
      expect(() => RxDraftSchema.parse(sc.expected)).not.toThrow();
    }
  });

  it('renders /consult workspace matching Stitch A2 with flags, safety alerts, and approve-blocking', () => {
    const routeHtml = renderToString(<App initialPath="/consult" enabledDocks={[]} />);
    expect(routeHtml).toContain('Queue (0)');
    expect(routeHtml).not.toContain('material-symbols-outlined');
    expect(routeHtml).not.toContain('slot:');

    const blockedWorkspace: ConsultWorkspaceDto = {
      encounter: {
        id: '00000000-0000-4000-8000-0000000000e2',
        token_number: 4,
        status: 'in_consult',
        vitals: { bp_systolic: 140, bp_diastolic: 90, temperature_f: 100.2, weight_kg: 72 },
        created_at: '2026-12-19T09:00:00.000Z',
      },
      patient: {
        id: '00000000-0000-4000-8000-0000000000p2',
        full_name: 'Test Patient Consult',
        phone: '+919000011223',
        age_years: 48,
        sex: 'male',
        weight_kg: 72,
        abha_number: null,
        allergies: [{ substance: 'Penicillin', reaction: 'Rash', severity: 'severe' }],
      },
      clinic: {
        id: '00000000-0000-4000-8000-0000000000a1',
        name: 'Test Clinic Alpha',
        city: 'Pune',
        state: 'Maharashtra',
        letterhead: {
          mode: 'blank',
          paper_size: 'A4',
          top_margin_mm: 28,
          bottom_margin_mm: 24,
          left_margin_mm: 16,
        },
        doctor_name: 'Dr. Test Sharma',
        doctor_profile: {
          qualifications: ['MBBS', 'MD'],
          registration_number: '2018/04/1942',
          council: 'MMC',
          specialty: 'General Medicine',
          signature_url: null,
        },
      },
      prescription: {
        id: '00000000-0000-4000-8000-0000000000r2',
        version: 1,
        status: 'draft',
        structured_rx: {
          audio_quality: 'ok',
          chief_complaints: [
            { text: 'Fever, dry cough x 3 days', source_quote: null, confidence: null },
          ],
          diagnosis: [
            {
              text: 'Acute Viral Fever',
              certainty: 'provisional',
              source_quote: null,
              confidence: null,
            },
          ],
          medications: [
            {
              brand: 'Dolo 650 Tab',
              generic_salt: 'Paracetamol 650 mg',
              dose: '1 tablet',
              frequency: '1-1-1',
              duration: { value: 5, unit: 'days' },
              route: 'oral',
              instructions: 'after food',
              source_quote: 'Dolo 650 teen baar khane ke baad paanch din',
              confidence: 0.96,
            },
            {
              brand: 'Azee 500 Tab',
              generic_salt: 'Azithromycin 500 mg',
              dose: '1 tablet',
              frequency: '1-0-0',
              duration: { value: 3, unit: 'days' },
              route: 'oral',
              instructions: 'after food',
              source_quote: 'Azee 500 subah ek goli teen din',
              confidence: 0.82,
            },
            {
              brand: 'Augmentin 625 Duo',
              generic_salt: 'Amoxicillin 500 mg + Clavulanic Acid 125 mg',
              dose: null,
              frequency: '1-0-1',
              duration: { value: 5, unit: 'days' },
              route: 'oral',
              instructions: 'after food',
              source_quote: 'Augmentin subah shaam',
              confidence: 0.52,
            },
          ],
          investigations: [{ name: 'CBC if fever > 5 days', source_quote: null }],
          advice: [{ text: 'Steam inhalation, stay hydrated', source_quote: null }],
          follow_up: { after_days: 3, condition: null, source_quote: null },
          prior_meds_mentioned_not_prescribed: [],
        },
        ai_draft_rx: {
          version: 1,
          provider: 'mock',
          moved_to_prior_meds: 0,
          approvable_as_is: false,
          alerts: [],
          rx: {
            audio_quality: 'ok',
            chief_complaints: [
              { text: 'Fever, dry cough x 3 days', source_quote: null, confidence: null },
            ],
            diagnosis: [
              {
                text: 'Acute Viral Fever',
                certainty: 'provisional',
                source_quote: null,
                confidence: null,
              },
            ],
            medications: [
              {
                brand: 'Dolo 650 Tab',
                generic_salt: 'Paracetamol 650 mg',
                dose: '1 tablet',
                frequency: '1-1-1',
                duration: { value: 5, unit: 'days' },
                route: 'oral',
                instructions: 'after food',
                source_quote: 'Dolo 650 teen baar khane ke baad paanch din',
                confidence: 0.96,
              },
              {
                brand: 'Azee 500 Tab',
                generic_salt: 'Azithromycin 500 mg',
                dose: '1 tablet',
                frequency: '1-0-0',
                duration: { value: 3, unit: 'days' },
                route: 'oral',
                instructions: 'after food',
                source_quote: 'Azee 500 subah ek goli teen din',
                confidence: 0.82,
              },
              {
                brand: 'Augmentin 625 Duo',
                generic_salt: 'Amoxicillin 500 mg + Clavulanic Acid 125 mg',
                dose: null,
                frequency: '1-0-1',
                duration: { value: 5, unit: 'days' },
                route: 'oral',
                instructions: 'after food',
                source_quote: 'Augmentin subah shaam',
                confidence: 0.52,
              },
            ],
            investigations: [{ name: 'CBC if fever > 5 days', source_quote: null }],
            advice: [{ text: 'Steam inhalation, stay hydrated', source_quote: null }],
            follow_up: { after_days: 3, condition: null, source_quote: null },
            prior_meds_mentioned_not_prescribed: [],
          },
          review: [
            {
              status: 'GREEN',
              flags: [],
              grounding: { overlap: 0.95, speaker: 'doctor' },
              needs_doctor_input: [],
              removed: [],
              match: {
                drug_id: 'd1',
                brand: 'Dolo 650 Tab',
                generic_salt: 'Paracetamol 650 mg',
                score: 0.98,
                band: 'GREEN',
              },
              candidates: [],
            },
            {
              status: 'AMBER',
              flags: ['LOW_MATCH'],
              grounding: { overlap: 0.88, speaker: 'doctor' },
              needs_doctor_input: [],
              removed: [],
              match: null,
              candidates: [
                {
                  drug_id: 'd2',
                  brand: 'Azee 500 Tab',
                  generic_salt: 'Azithromycin 500 mg',
                  score: 0.78,
                  band: 'AMBER',
                },
              ],
            },
            {
              status: 'RED',
              flags: ['UNGROUNDED', 'NEEDS_INPUT'],
              grounding: { overlap: 0.3, speaker: 'doctor' },
              needs_doctor_input: ['dose'],
              removed: [],
              match: null,
              candidates: [],
            },
          ],
        },
        approved_at: null,
        approved_by: null,
      },
      safety_alerts: [
        { code: 'ALLERGY', severity: 'block', indexes: [2], allergen: 'penicillin' },
        { code: 'SCHEDULE_H1', severity: 'info', indexes: [1] },
      ],
      missing: [{ index: 2, field: 'dose' }],
      ambient_consent_granted: true,
      scribe_mode: 'ambient',
      history: [],
    };

    const blockedHtml = renderToString(
      <DockProvider docks={webDocks} enabled={[]}>
        <ConsultPage
          initialWorkspace={blockedWorkspace}
          initialQueue={[
            {
              encounter_id: blockedWorkspace.encounter.id,
              token_number: 4,
              status: 'in_consult',
              queue_position: 1,
              created_at: '2026-12-19T09:00:00.000Z',
              patient: {
                id: blockedWorkspace.patient.id,
                full_name: blockedWorkspace.patient.full_name,
                age_years: 48,
                sex: 'male',
                allergies: blockedWorkspace.patient.allergies,
              },
            },
          ]}
        />
      </DockProvider>,
    );

    expect(blockedHtml).toContain('Queue (1)');
    expect(blockedHtml).toContain('Test Patient Consult · 48M');
    expect(blockedHtml).toContain('Allergy: Penicillin');
    expect(blockedHtml).toContain('BP 140/90 · 100.2°F · 72kg');
    expect(blockedHtml).toContain('Dolo 650 Tab');
    expect(blockedHtml).toContain('decoration-safety-amber');
    expect(blockedHtml).toContain('Select dose');
    expect(blockedHtml).toContain('Dose pending');
    expect(blockedHtml).toContain('Confirm override');
    expect(blockedHtml).toContain('Keep');
    expect(blockedHtml).toContain('1 missing dose · 1 unconfirmed medicine · 1 allergy alert');
    expect(blockedHtml).toMatch(
      /<button[^>]*disabled=""[^>]*data-state="blocked"[^>]*>|data-state="blocked"[^>]*disabled=""/,
    );
    expect(blockedHtml).toContain('<span>Approve</span>');
    expect(blockedHtml).not.toContain('Verified');
    expect(blockedHtml).not.toContain('material-symbols-outlined');
    expect(blockedHtml).not.toContain('slot:');

    // One-step reading: the doctor sees the words Google wrote down and confirms each medicine.
    const aiDraft = blockedWorkspace.prescription.ai_draft_rx;
    if (!aiDraft) throw new Error('the workspace has an AI draft');
    const oneStepHtml = renderToString(
      <DockProvider docks={webDocks} enabled={[]}>
        <ConsultPage
          initialWorkspace={{
            ...blockedWorkspace,
            prescription: {
              ...blockedWorkspace.prescription,
              ai_draft_rx: {
                ...aiDraft,
                review: aiDraft.review.map((r) => ({
                  ...r,
                  status: 'AMBER',
                  flags: ['QUOTE_UNCHECKED'],
                })),
              },
            },
          }}
          initialQueue={[]}
        />
      </DockProvider>,
    );
    expect(oneStepHtml).toContain('Heard: “Dolo 650 teen baar khane ke baad paanch din”');
    expect(oneStepHtml).toContain('Confirm');
    expect(oneStepHtml).not.toContain('Not heard in the recording.');
    expect(oneStepHtml).toContain('3 unconfirmed medicines');

    // Complete workspace (no missing fields, no ungrounded rows, no block alerts) enables Approve
    const readyWorkspace: ConsultWorkspaceDto = {
      ...blockedWorkspace,
      clinic: {
        ...blockedWorkspace.clinic,
        letterhead: {
          ...blockedWorkspace.clinic.letterhead,
          mode: 'preprinted',
          top_margin_mm: 40,
        },
      },
      prescription: {
        ...blockedWorkspace.prescription,
        ai_draft_rx: null,
        structured_rx: {
          ...blockedWorkspace.prescription.structured_rx,
          medications: blockedWorkspace.prescription.structured_rx.medications.slice(0, 1),
        },
      },
      safety_alerts: [],
      missing: [],
    };
    const readyHtml = renderToString(
      <DockProvider docks={webDocks} enabled={[]}>
        <ConsultPage initialWorkspace={readyWorkspace} initialQueue={[]} />
      </DockProvider>,
    );
    expect(readyHtml).toContain('data-letterhead-mode="preprinted"');
    expect(readyHtml).not.toContain('data-approve-blocker');
    expect(readyHtml).toContain('data-state="ready"');
    expect(readyHtml).toContain('<span>Approve</span>');
    expect(readyHtml).not.toMatch(/<button[^>]*disabled=""[^>]*data-state="ready"/);

    // Scribe eval gate closed (`dictation_or_manual`) hides Start Recording even when ambient-scribe dock is enabled
    const gatedHtml = renderToString(
      <DockProvider docks={webDocks} enabled={['ambient-scribe']}>
        <ConsultPage
          initialWorkspace={{ ...readyWorkspace, scribe_mode: 'dictation_or_manual' }}
          initialQueue={[]}
        />
      </DockProvider>,
    );
    expect(gatedHtml).not.toContain('Start recording');

    // Open on a test system only (T-125): the screen says so above the recorder.
    const testHtml = (scribe_test_only: boolean) =>
      renderToString(
        <DockProvider docks={webDocks} enabled={['ambient-scribe']}>
          <ConsultPage
            initialWorkspace={{ ...readyWorkspace, scribe_test_only }}
            initialQueue={[]}
          />
        </DockProvider>,
      );
    expect(testHtml(true)).toContain('Test data only. Do not record a real patient.');
    expect(testHtml(false)).not.toContain('Test data only');

    // Voice without a passed test (T-191): the doctor is told, every time.
    const untestedHtml = (scribe_untested: boolean) =>
      renderToString(
        <DockProvider docks={webDocks} enabled={['ambient-scribe']}>
          <ConsultPage
            initialWorkspace={{ ...readyWorkspace, scribe_untested }}
            initialQueue={[]}
          />
        </DockProvider>,
      );
    expect(untestedHtml(true)).toContain('Voice is not tested for this clinic.');
    expect(untestedHtml(false)).not.toContain('Voice is not tested');

    // Paid Google with something missing (T-095): one sentence and no button that can't work.
    const refusedHtml = renderToString(
      <DockProvider docks={webDocks} enabled={['ambient-scribe', 'quick-dictate']}>
        <ConsultPage
          initialWorkspace={{ ...readyWorkspace, scribe_refusal: 'google_limit_reached' }}
          initialQueue={[]}
        />
      </DockProvider>,
    );
    expect(refusedHtml).toContain('this clinic has reached its monthly voice limit');
    expect(refusedHtml).not.toContain('Start recording');

    expect(
      safetyAlertKey({
        code: 'ALLERGY',
        severity: 'block',
        indexes: [2, 0],
        allergen: 'Penicillin ',
      }),
    ).toBe('ALLERGY:0,2:penicillin');
  });

  it('renders /overview (Stitch a9) and /docks (Stitch a10) and aliases /templates', () => {
    const overviewHtml = renderToString(
      <OwnerOverviewPage
        initialState={{
          ok: true,
          role: 'owner',
          clinic: {
            id: '00000000-0000-4000-8000-0000000000a1',
            name: 'Test Clinic Alpha',
            city: 'Bengaluru',
            state: 'Karnataka',
          },
          patients_seen: 312,
          patients_seen_delta_pct: 12,
          total_collections_paise: 18420000,
          upi_pct: 76,
          cash_pct: 24,
          fee_tally_available: true,
          avg_wait_minutes: 11,
          scribe_consults: 262,
          scribe_adoption_pct: 84,
          daily_volume: [
            { date: '2026-12-15', day_label: 'Mon', count: 42 },
            { date: '2026-12-16', day_label: 'Tue', count: 51 },
            { date: '2026-12-17', day_label: 'Wed', count: 38 },
            { date: '2026-12-18', day_label: 'Thu', count: 47 },
            { date: '2026-12-19', day_label: 'Fri', count: 54 },
            { date: '2026-12-20', day_label: 'Sat', count: 58 },
            { date: '2026-12-21', day_label: 'Sun', count: 22 },
          ],
          top_diagnoses: [
            { text: 'Acute Viral Fever', count: 94, pct: 30 },
            { text: 'Upper Respiratory Infection', count: 68, pct: 22 },
          ],
          digest_enabled: true,
        }}
      />,
    );
    expect(overviewHtml).toContain('Last 7 days');
    // Hidden until something sends the summary (T-116).
    expect(overviewHtml).not.toContain('Nightly summary');
    expect(overviewHtml).toContain('Patients each day');
    expect(overviewHtml).toContain('312');
    expect(overviewHtml).toContain('₹1,84,200');
    expect(overviewHtml).toContain('76%');
    expect(overviewHtml).toContain('11 min');
    expect(overviewHtml).toContain('84%');
    expect(overviewHtml).toContain('Paid by UPI');
    expect(overviewHtml).toContain('Most common diagnoses');
    expect(overviewHtml).toContain('Acute Viral Fever');
    expect(overviewHtml).toContain('tabular-nums');
    expect(overviewHtml).not.toContain('material-symbols-outlined');
    expect(overviewHtml).not.toContain('slot:');

    const docksHtml = renderToString(
      <DocksPlanPage
        initialState={{
          ok: true,
          role: 'owner',
          period_start: '2026-12-01',
          clinic: {
            id: '00000000-0000-4000-8000-0000000000a1',
            name: 'Test Clinic Alpha',
            city: 'Bengaluru',
            state: 'Karnataka',
          },
          subscription: {
            id: '00000000-0000-4000-8000-0000000000s1',
            status: 'active',
            starts_at: '2026-12-01T00:00:00.000Z',
            ends_at: '2027-01-19T00:00:00.000Z',
            plan: {
              name: 'Growth Clinic',
              billing_period: 'monthly',
              period_price_paise: 199950,
              monthly_price_paise: 199950,
              gst: 'none',
              renews_on: null,
            },
          },
          meters: [
            {
              dock_id: 'ambient-scribe',
              dock_name: 'Ambient scribe',
              meter_key: 'consults',
              used: 240,
              limit: 600,
            },
            {
              dock_id: 'whatsapp-delivery',
              dock_name: 'WhatsApp delivery',
              meter_key: 'messages',
              used: 820,
              limit: 1000,
            },
          ],
          docks: [
            {
              id: 'ambient-scribe',
              name: 'Ambient AI Scribe',
              tier: 'mvp',
              description: 'Hinglish consultation capture with 5-minute audio auto-wipe.',
              status: 'active',
              source: 'plan',
              trial_days_left: null,
              expires_at: null,
              has_open_request: false,
            },
            {
              id: 'mini-pharmacy',
              name: 'Mini Pharmacy',
              tier: 'v2',
              description: 'Live e-Rx dispense queue, FEFO batch pick, and Schedule H1 log.',
              status: 'trial',
              source: 'trial',
              trial_days_left: 7,
              expires_at: '2026-12-28T00:00:00.000Z',
              has_open_request: false,
            },
            {
              id: 'tv-board',
              name: 'Waiting Room TV Board',
              tier: 'v1',
              description: 'Frameless 16:9 token display for your clinic waiting area.',
              status: 'locked',
              source: null,
              trial_days_left: null,
              expires_at: null,
              has_open_request: false,
            },
          ],
          requests: [
            {
              id: '00000000-0000-4000-8000-0000000000q1',
              dock_id: 'lab-lite',
              dock_name: 'Lab Lite',
              note: 'Need CBC barcode print',
              status: 'open',
              created_at: '2026-12-14T10:00:00.000Z',
              resolved_at: null,
            },
          ],
        }}
      />,
    );
    expect(docksHtml).toContain('Features and plan');
    expect(docksHtml).toContain('Growth Clinic, ₹1,999.50 a month');
    expect(docksHtml).not.toContain('GST');
    expect(docksHtml).toContain('AI Scribe');
    expect(docksHtml).toContain('240 of 600 used');
    expect(docksHtml).toContain('820 of 1,000 used');
    expect(docksHtml).toContain('Your requests');
    expect(docksHtml).toContain('Trial, 7 days left');
    expect(docksHtml).toContain('Ask to keep it');
    expect(docksHtml).toContain('Ask for this');
    expect(docksHtml).not.toContain('material-symbols-outlined');
    expect(docksHtml).not.toContain('slot:');

    // Router checks for /overview, /docks, and /templates alias
    expect(renderToString(<App initialPath="/overview" />)).toContain('Last 7 days');
    expect(renderToString(<App initialPath="/docks" />)).toContain('Features and plan');
    const templatesRoute = renderToString(<App initialPath="/templates" enabledDocks={[]} />);
    expect(templatesRoute).toContain('Templates and formulary is not active');
  });
});

describe('switched-off features on the front desk (T-056)', () => {
  const state = {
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
    settings: null,
    queueCount: 0,
  } as const;
  const render = (enabledDocks: string[]) =>
    renderToString(<ReceptionPage initialState={{ ...state }} enabledDocks={enabledDocks} />);

  it('offers the queue only when it is on', () => {
    const on = render(['reception-queue', 'appointments']);
    expect(on).toContain('Open the front desk');
    const off = render([]);
    expect(off).not.toContain('Open the front desk');
  });
});
