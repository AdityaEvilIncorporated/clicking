import { expect, test } from './signed-in';

const CLINIC_ID = '00000000-0000-4000-8000-0000000000a1';
const PATIENT_A_ID = '00000000-0000-4000-8000-0000000000p1';
const PATIENT_B_ID = '00000000-0000-4000-8000-0000000000p2';
const ENCOUNTER_ID = '00000000-0000-4000-8000-0000000000e1';

// Minimal valid 1x1 PNG (67 bytes) for signature upload verification.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test.describe('Patients a4 & Settings/Letterhead/Audit a11 (T-026)', () => {
  test('patient directory, longitudinal profile, queue check-in, letterhead save, signature upload, and audit viewer', async ({
    page,
  }, testInfo) => {
    let approverKnown = false;
    const externalCdnRequests: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('fonts.googleapis.com') || url.includes('fonts.gstatic.com')) {
        externalCdnRequests.push(url);
      }
    });

    let savedLetterhead = {
      mode: 'preprinted',
      paper_size: 'A4',
      top_margin_mm: 42,
      bottom_margin_mm: 24,
      left_margin_mm: 16,
    };
    let savedSignatureUrl: string | null = null;
    let signatureLinks = false;
    const invites: {
      id: string;
      email: string;
      full_name: string;
      role: string;
      status: string;
      created_at: string;
      emailed_at: string | null;
    }[] = [];

    const members = [
      { n: 1, role: 'owner', full_name: 'Dr. Test Owner', email: 'owner.a@example.test' },
      { n: 2, role: 'nurse', full_name: 'Test Staff Two', email: 'staff.two@example.test' },
    ].map(({ n, ...m }) => ({
      id: `00000000-0000-4000-8000-0000000000m${n}`,
      user_id: `00000000-0000-4000-8000-0000000001a${n}`,
      doctor_profile: null as unknown,
      active: true,
      created_at: '2026-12-19T08:00:00.000Z',
      ...m,
    }));

    const patients = [
      {
        id: PATIENT_A_ID,
        clinic_id: CLINIC_ID,
        phone: '+919000044120',
        full_name: 'Test Patient Alpha',
        age_years: 48,
        sex: 'male',
        weight_kg: 72,
        abha_number: '91-4420-8812-1904',
        allergies: [{ substance: 'Penicillin', reaction: 'Rash', severity: 'severe' }],
        created_at: '2026-12-19T08:00:00.000Z',
        last_visit_at: '2026-12-19T09:00:00.000Z',
        family_count: 2,
      },
      {
        id: PATIENT_B_ID,
        clinic_id: CLINIC_ID,
        phone: '+919000044120',
        full_name: 'Test Patient Beta',
        age_years: 44,
        sex: 'female',
        weight_kg: 61,
        abha_number: null,
        allergies: [],
        created_at: '2026-12-19T08:05:00.000Z',
        last_visit_at: '2026-12-14T09:00:00.000Z',
        family_count: 2,
      },
    ];

    const auditLogs: {
      id: string;
      actor_user_id: string;
      actor_label: string;
      actor_role: string;
      action: string;
      entity_type: string;
      entity_id: string;
      metadata: Record<string, string>;
      occurred_at: string;
    }[] = [
      {
        id: '00000000-0000-4000-8000-0000000000l1',
        actor_user_id: '00000000-0000-4000-8000-0000000001a1',
        actor_label: 'Dr. Test Owner',
        actor_role: 'owner',
        action: 'clinic.created',
        entity_type: 'clinic',
        entity_id: CLINIC_ID,
        metadata: { practice_type: 'solo' },
        occurred_at: '2026-12-19T08:00:00.000Z',
      },
    ];

    await page.route('**/api/**', async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      const method = route.request().method();

      if (path === '/api/me') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            user: {
              id: '00000000-0000-4000-8000-0000000001a1',
              email: 'owner.a@example.test',
              full_name: 'Dr. Test Owner',
              is_super_admin: false,
              two_factor_enabled: false,
            },
            memberships: [
              {
                clinic_id: CLINIC_ID,
                clinic_name: 'Test Clinic Alpha',
                clinic_slug: 'test-clinic-alpha',
                city: 'Bengaluru',
                role: 'owner',
              },
            ],
            activeClinicId: CLINIC_ID,
            activeRole: 'owner',
          }),
        });
        return;
      }

      if (path === '/api/clinic/bootstrap') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            role: 'owner',
            clinic: {
              id: CLINIC_ID,
              name: 'Test Clinic Alpha',
              slug: 'test-clinic-alpha',
              city: 'Bengaluru',
              state: 'Karnataka',
              data_region: 'ap-mumbai-1',
            },
            settings: {
              practice_type: 'solo',
              phone: '+919000012345',
              letterhead: savedLetterhead,
            },
            queueCount: 0,
          }),
        });
        return;
      }

      if (path === '/api/docks') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ enabled: ['reception-queue'] }),
        });
        return;
      }

      if (path === '/api/patients' && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, patients }),
        });
        return;
      }

      if (path === `/api/patients/${PATIENT_A_ID}` && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            patient: patients[0],
            familyMembers: [
              { id: PATIENT_B_ID, full_name: 'Test Patient Beta', age_years: 44, sex: 'female' },
            ],
            consents: [],
            encounters: [
              {
                id: ENCOUNTER_ID,
                doctor_id: null,
                token_number: 1,
                status: 'completed',
                vitals: { bp_systolic: 138, bp_diastolic: 88, pulse_bpm: 82, weight_kg: 72 },
                created_at: '2026-12-19T09:00:00.000Z',
              },
            ],
            prescriptions: [
              {
                id: '00000000-0000-4000-8000-0000000000r1',
                encounter_id: ENCOUNTER_ID,
                version: 1,
                status: 'approved',
                structured_rx: {
                  audio_quality: null,
                  chief_complaints: [],
                  diagnosis: [
                    {
                      text: 'Acute Viral Fever',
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
                approved_at: '2026-12-19T09:15:00.000Z',
                approved_by: '00000000-0000-4000-8000-0000000001a1',
                created_at: '2026-12-19T09:05:00.000Z',
              },
            ],
          }),
        });
        return;
      }

      if (path === `/api/patients/${PATIENT_A_ID}/queue` && method === 'POST') {
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, encounter: { id: ENCOUNTER_ID, token_number: 14 } }),
        });
        return;
      }

      if (path.endsWith('/approver') && method === 'GET') {
        await route.fulfill(
          approverKnown
            ? {
                status: 200,
                json: {
                  ok: true,
                  approver: {
                    name: 'Dr. Saved Approver',
                    qualifications: ['MBBS'],
                    council: 'Test Medical Council',
                    registration_number: 'TEST-77001',
                  },
                },
              }
            : { status: 409, json: { ok: false, error: 'The prescribing doctor has no details' } },
        );
        return;
      }

      if (path === `/api/patients/${PATIENT_A_ID}/export` && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, export: { patient: patients[0] } }),
        });
        return;
      }

      if (path === '/api/settings' && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            role: 'owner',
            clinic: {
              id: CLINIC_ID,
              name: 'Test Clinic Alpha',
              slug: 'test-clinic-alpha',
              city: 'Bengaluru',
              state: 'Karnataka',
              data_region: 'ap-mumbai-1',
            },
            settings: {
              practice_type: 'solo',
              phone: '+919000012345',
              letterhead: savedLetterhead,
              owner_doctor_profile: {
                registration_number: 'TEST-48291',
                council: 'Test Medical Council',
                qualifications: ['MBBS', 'MD'],
                specialty: 'General Medicine',
                signature_url: savedSignatureUrl,
              },
              updated_at: '2026-12-19T08:00:00.000Z',
            },
            members,
            invites,
          }),
        });
        return;
      }

      if (path === '/api/settings' && method === 'PUT') {
        const body = route.request().postDataJSON() as { letterhead?: typeof savedLetterhead };
        if (body.letterhead) savedLetterhead = body.letterhead;
        auditLogs.unshift({
          id: '00000000-0000-4000-8000-0000000000l2',
          actor_user_id: '00000000-0000-4000-8000-0000000001a1',
          actor_label: 'Dr. Test Owner',
          actor_role: 'owner',
          action: 'clinic.settings_updated',
          entity_type: 'clinic',
          entity_id: CLINIC_ID,
          metadata: { sections: 'letterhead' },
          occurred_at: '2026-12-20T08:30:00.000Z',
        });
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            settings: {
              practice_type: 'solo',
              phone: '+919000012345',
              letterhead: savedLetterhead,
              owner_doctor_profile: null,
              updated_at: '2026-12-20T08:30:00.000Z',
            },
          }),
        });
        return;
      }

      if (path === '/api/settings/signature' && method === 'POST') {
        const key = `clinics/${CLINIC_ID}/signatures/test-sig.png`;
        savedSignatureUrl = `http://localhost:5173/api/settings/signature?key=${encodeURIComponent(key)}`;
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            key,
            size: TINY_PNG.byteLength,
            signature_url: savedSignatureUrl,
            linked: signatureLinks,
          }),
        });
        return;
      }

      if (path === '/api/settings/signature' && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: TINY_PNG,
        });
        return;
      }

      if (path === '/api/settings/staff/invite' && method === 'POST') {
        const body = route.request().postDataJSON() as {
          email: string;
          full_name: string;
          role: string;
        };
        invites.push({
          id: '00000000-0000-4000-8000-0000000000i1',
          email: body.email,
          full_name: body.full_name,
          role: body.role,
          status: 'pending',
          created_at: '2026-12-20T08:31:00.000Z',
          emailed_at: null,
        });
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, outcome: 'invited', mail: 'failed' }),
        });
        return;
      }

      const again = invites.find((i) => path === `/api/settings/staff/invites/${i.id}/send`);
      if (again && method === 'POST') {
        again.emailed_at = '2026-12-20T08:33:00.000Z';
        await route.fulfill({ status: 200, json: { ok: true, mail: 'sent' } });
        return;
      }

      if (path === '/api/settings/my-name' && method === 'PUT') {
        await route.fulfill({ status: 200, json: { ok: true, full_name: 'Test' } });
        return;
      }

      const member = members.find((m) => path === `/api/settings/staff/members/${m.id}`);
      if (member && (method === 'PATCH' || method === 'DELETE')) {
        if (method === 'DELETE') member.active = false;
        else Object.assign(member, route.request().postDataJSON());
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, id: member.id }),
        });
        return;
      }

      const corrected = members.find(
        (m) => path === `/api/settings/staff/members/${m.id}/doctor` && method === 'PUT',
      );
      if (corrected) {
        Object.assign(corrected, { doctor_profile: route.request().postDataJSON() });
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, id: corrected.id }),
        });
        return;
      }

      if (path === '/api/audit-logs' && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, logs: auditLogs }),
        });
        return;
      }

      await route.continue();
    });

    // 1. Patients Directory + Longitudinal Chart (/patients)
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/patients');
    await expect(page.getByRole('heading', { name: 'Patients' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Test Patient Alpha, 48 M' })).toBeVisible();
    await expect(page.getByText('Acute Viral Fever')).toBeVisible();
    await expect(page.getByText('Allergy: Penicillin')).toBeVisible();

    await page.screenshot({ path: testInfo.outputPath('a4-patients-desktop.png') });

    // 1-click Add to Queue
    await page.getByRole('button', { name: 'Add to Queue' }).first().click();
    await expect(page.getByText('Token #14 added to queue')).toBeVisible();

    // Reprint carries the saved approver, and refuses when there is none (T-088)
    await page.evaluate(() => {
      window.print = () => undefined;
    });
    await page.getByRole('button', { name: 'Print again' }).click();
    await expect(page.getByText('The prescribing doctor has no details')).toBeVisible();
    await expect(page.getByTestId('reprint-approver')).toHaveCount(0);
    approverKnown = true;
    await page.getByRole('button', { name: 'Print again' }).click();
    await expect(page.getByTestId('reprint-approver')).toHaveText(
      'Dr. Saved Approver, MBBS · Test Medical Council · Reg. No. TEST-77001',
    );

    // 2. Settings: Letterhead Calibrator + Save + Signature Upload + Staff Invite + Audit Log
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Letterhead' })).toBeVisible();

    await page.getByRole('radio', { name: 'A5' }).click();
    await expect(page.getByRole('radio', { name: 'A5' })).toBeChecked();
    const topSlider = page.getByLabel('Top space (mm)');
    await topSlider.fill('50');
    await expect(page.locator('#val-top')).toHaveText('50 mm');

    await page.screenshot({ path: testInfo.outputPath('a11-settings-letterhead.png') });

    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Settings saved')).toBeVisible();
    expect(savedLetterhead).toMatchObject({ paper_size: 'A5', top_margin_mm: 50 });

    // Doctor Profile & Signature upload
    await page.getByRole('button', { name: 'Doctor and signature' }).click();
    const file = { name: 'signature.png', mimeType: 'image/png', buffer: TINY_PNG };
    // Stored, but in nobody's details: the screen must not call that "uploaded" (T-141).
    await page.getByLabel('Upload doctor signature').setInputFiles(file);
    await expect(page.getByText('This signature is not saved yet.')).toBeVisible();
    await expect(page.getByText('Signature uploaded')).toHaveCount(0);
    signatureLinks = true;
    await page.getByLabel('Upload doctor signature').setInputFiles(file);
    await expect(page.getByText('Signature uploaded')).toBeVisible();
    await expect(page.getByText('This signature is not saved yet.')).toHaveCount(0);
    await expect(page.getByAltText('Uploaded doctor signature')).toBeVisible();

    // Team & Roles invite
    await page.getByRole('button', { name: 'Team' }).click();
    await page.getByRole('button', { name: 'Invite someone' }).click();
    await page.getByPlaceholder('Priya Nair').fill('Test Nurse');
    await page.getByPlaceholder('staff@clinic.in').fill('nurse.test@example.test');
    await page.getByRole('button', { name: 'Send invitation' }).click();
    // The email failed: the page says so and keeps the invitation (T-126).
    await expect(page.getByRole('alert')).toContainText(
      'Invitation saved. The email to nurse.test@example.test was not sent.',
    );
    await expect(page.getByRole('cell', { name: 'Invited, email not sent' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('t126-email-not-sent.png') });
    await page.getByRole('button', { name: 'Send the invitation to Test Nurse again' }).click();
    await expect(page.getByText('An email was sent to nurse.test@example.test.')).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Invited, emailed 20 Dec' })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('t126-email-sent.png') });

    await page.getByRole('button', { name: 'Your name' }).click();
    await page.getByLabel('Full name').fill('Dr. Test Owner');
    await page.getByRole('button', { name: 'Save name' }).click();
    await expect(page.getByText('Your name is saved')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('t126-your-name.png') });
    await page.getByRole('button', { name: 'Team' }).click();

    // The only owner has no staff actions on their own row (T-082)
    await expect(
      page.getByRole('button', { name: /(Remove|Change role for) Dr\. Test Owner/ }),
    ).toHaveCount(0);

    // On a phone the row's actions are on screen, not behind a sideways swipe
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(async () => {
        const box = await page
          .getByRole('button', { name: 'Change role for Test Staff Two' })
          .boundingBox();
        return box ? box.x + box.width : Infinity;
      })
      .toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 1366, height: 768 });

    // Change a role: a doctor needs registration details
    await page.getByRole('button', { name: 'Change role for Test Staff Two' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'Change role' })).toBeDisabled();
    await dialog.getByLabel('New role').selectOption('doctor');
    await dialog.getByLabel('Registration number').fill('TEST-10293');
    await dialog.getByLabel('Medical council').fill('Test Medical Council');
    await dialog.getByLabel('Qualifications').fill('MBBS, MD');
    await page.screenshot({ path: testInfo.outputPath('a11-settings-change-role.png') });
    await dialog.getByRole('button', { name: 'Change role' }).click();
    await expect(page.getByText('Role changed')).toBeVisible();
    expect(members[1]).toMatchObject({
      role: 'doctor',
      doctor_profile: { registration_number: 'TEST-10293', qualifications: ['MBBS', 'MD'] },
    });

    // Correct the doctor's details without changing the role (T-114)
    await page.getByRole('button', { name: 'Edit details of Test Staff Two' }).click();
    await expect(dialog.getByLabel('Registration number')).toHaveValue('TEST-10293');
    await dialog.getByLabel('Registration number').fill('');
    await dialog.getByRole('button', { name: 'Save details' }).click();
    await expect(dialog).toBeVisible(); // a registration number is required
    await dialog.getByLabel('Registration number').fill('TEST-10294');
    await page.screenshot({ path: testInfo.outputPath('a11-settings-doctor-details.png') });
    await dialog.getByRole('button', { name: 'Save details' }).click();
    await expect(page.getByText('Doctor details saved')).toBeVisible();
    expect(members[1]).toMatchObject({
      role: 'doctor',
      doctor_profile: { registration_number: 'TEST-10294', council: 'Test Medical Council' },
    });

    // Remove: asks first, and Cancel or Escape changes nothing
    const removeButton = page.getByRole('button', { name: 'Remove Test Staff Two' });
    await removeButton.click();
    await expect(dialog.getByRole('heading', { name: 'Remove Test Staff Two?' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(members[1]?.active).toBe(true);
    await removeButton.click();
    await page.screenshot({ path: testInfo.outputPath('a11-settings-remove-staff.png') });
    await dialog.getByRole('button', { name: 'Remove from clinic' }).click();
    await expect(page.getByText('Staff member removed')).toBeVisible();
    await expect(removeButton).toHaveCount(0);
    await expect(page.getByRole('cell', { name: 'Inactive' })).toBeVisible();

    // Audit Log viewer
    await page.getByRole('button', { name: 'Activity log' }).click();
    await expect(page.getByText('clinic.settings_updated')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('a11-settings-audit.png') });

    // Confirm offline-safe fonts & bundled SVG icons only
    expect(externalCdnRequests).toEqual([]);
  });
});
