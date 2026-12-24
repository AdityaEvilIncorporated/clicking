import { expect, test } from '@playwright/test';

const ENCOUNTER_ID = '00000000-0000-4000-8000-0000000000e4';
const RX_ID = '00000000-0000-4000-8000-0000000000a4';
const SHARE_TOKEN = '11111111222233334444555555555555.E2eOpaqueToken1234567890123456';
const PUBLIC_ORIGIN = 'http://localhost:5175';

const WORKSPACE = {
  encounter: {
    id: ENCOUNTER_ID,
    token_number: 14,
    status: 'in_consult',
    vitals: { bp_systolic: 130, bp_diastolic: 84, temperature_f: 99.8, weight_kg: 72 },
    created_at: '2026-12-20T09:30:00.000Z',
  },
  patient: {
    id: '00000000-0000-4000-8000-0000000000p4',
    full_name: 'Test Ramesh Verma',
    phone: '+919000041978',
    age_years: 48,
    sex: 'male',
    weight_kg: 72,
    abha_number: null,
    allergies: [],
  },
  clinic: {
    id: '11111111-2222-3333-4444-555555555555',
    name: 'Arogya Care Clinic',
    city: 'Pune',
    state: 'Maharashtra',
    letterhead: {
      mode: 'blank',
      paper_size: 'A4',
      top_margin_mm: 28,
      bottom_margin_mm: 24,
      left_margin_mm: 16,
    },
    doctor_name: 'Dr. Ananya Sharma',
    doctor_profile: {
      registration_number: 'MMC-2026-44102',
      council: 'Maharashtra Medical Council',
      qualifications: ['MBBS', 'MD'],
      specialty: 'General Medicine',
      signature_url: null,
    },
  },
  prescription: {
    id: RX_ID,
    version: 1,
    status: 'draft',
    structured_rx: {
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
        {
          brand: 'Azee 500',
          generic_salt: 'Azithromycin 500 mg',
          dose: '1 tablet',
          frequency: 'OD',
          duration: { value: 3, unit: 'days' },
          route: 'oral',
          instructions: 'after food',
          source_quote: null,
          confidence: null,
        },
      ],
      investigations: [{ name: 'CBC', source_quote: null }],
      advice: [{ text: 'Warm saline gargles, plenty of fluids', source_quote: null }],
      prior_meds_mentioned_not_prescribed: [],
      follow_up: { after_days: 5, condition: null, source_quote: null },
      audio_quality: null,
    },
    ai_draft_rx: null,
    approved_at: null,
    approved_by: null,
  },
  safety_alerts: [],
  missing: [],
  ambient_consent_granted: false,
  scribe_mode: 'dictation_or_manual',
  history: [
    {
      id: '00000000-0000-4000-8000-0000000000f1',
      encounter_id: '00000000-0000-4000-8000-0000000000f2',
      version: 1,
      approved_at: '2026-12-01T09:00:00.000Z',
      structured_rx: {
        chief_complaints: [],
        diagnosis: [],
        medications: [
          {
            brand: 'Augmentin 625',
            generic_salt: 'amoxicillin + clavulanic acid',
            dose: '1 tablet',
            frequency: 'BD',
            duration: { value: 5, unit: 'days' },
            route: 'oral',
            instructions: null,
            source_quote: null,
            confidence: null,
          },
        ],
        investigations: [],
        advice: [],
        prior_meds_mentioned_not_prescribed: [],
        follow_up: null,
        audio_quality: null,
      },
      safety_overrides: [
        { code: 'ALLERGY', indexes: [0], subject: 'penicillin', reason: 'Tolerated last year' },
      ],
    },
  ],
};

test('T-024 E2E: approve Rx -> client-side PDF -> neutral wa.me share -> C2 PIN gate & unlocked card', async ({
  page,
}) => {
  let uploadedPdfBytes: Buffer | null = null;
  let uploadedLanguage: string | null = null;

  await page.route('**/api/docks', async (route) => {
    await route.fulfill({ status: 200, json: { ok: true, enabled: [] } });
  });
  await page.route('**/api/consult/queue', async (route) => {
    await route.fulfill({
      status: 200,
      json: {
        ok: true,
        items: [
          {
            encounter_id: ENCOUNTER_ID,
            token_number: 14,
            status: 'in_consult',
            queue_position: null,
            created_at: WORKSPACE.encounter.created_at,
            patient: {
              id: WORKSPACE.patient.id,
              full_name: WORKSPACE.patient.full_name,
              age_years: WORKSPACE.patient.age_years,
              sex: WORKSPACE.patient.sex,
              allergies: [],
            },
          },
        ],
      },
    });
  });
  await page.route(`**/api/consult/${ENCOUNTER_ID}`, async (route) => {
    await route.fulfill({ status: 200, json: { ok: true, workspace: WORKSPACE } });
  });
  await page.route(`**/api/consult/${ENCOUNTER_ID}/approve`, async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as { rx: unknown };
    await route.fulfill({
      status: 200,
      json: {
        ok: true,
        prescription: {
          id: RX_ID,
          version: 1,
          status: 'approved',
          structured_rx: body.rx,
          edit_diff: null,
          approved_at: '2026-12-20T09:35:00.000Z',
          approved_by: 'doc-1',
          approver: {
            name: 'Dr. Saved Approver',
            qualifications: ['MBBS'],
            council: 'Test Medical Council',
            registration_number: 'TEST-77001',
          },
        },
        safety_alerts: [],
        handoff: { encounter_id: ENCOUNTER_ID, prescription_id: RX_ID, version: 1 },
      },
    });
  });
  // Saving the PDF fails once: the approval stands, the doctor is told, and can try again (T-134).
  const storedPdfs: string[] = [];
  let storeTries = 0;
  await page.route(`**/api/rx/${RX_ID}/pdf`, async (route) => {
    storeTries += 1;
    if (storeTries === 1) {
      return route.fulfill({
        status: 503,
        json: { ok: false, error: 'File storage is not set up' },
      });
    }
    storedPdfs.push((route.request().postDataJSON() as { pdfBase64: string }).pdfBase64);
    return route.fulfill({ status: 201, json: { ok: true, already_stored: false } });
  });
  await page.route(`**/api/rx/${RX_ID}/share`, async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as {
      pdfBase64?: string;
      language?: string;
    };
    uploadedPdfBytes = body.pdfBase64 ? Buffer.from(body.pdfBase64, 'base64') : null;
    uploadedLanguage = body.language ?? null;

    const sharePath = `/p/rx/${SHARE_TOKEN}`;
    const shareUrl = `${PUBLIC_ORIGIN}${sharePath}`;
    const msg = `Your prescription from Arogya Care Clinic is ready. View & download: ${shareUrl}`;
    const whatsappUrl = `https://wa.me/919000041978?text=${encodeURIComponent(msg)}`;
    await route.fulfill({
      status: 201,
      json: {
        ok: true,
        token: SHARE_TOKEN,
        sharePath,
        shareUrl,
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        language: body.language ?? 'en',
        pinHint: 'Last 4 digits of registered phone',
        pdfStorageKey: `clinics/${WORKSPACE.clinic.id}/rx/${RX_ID}/v1.pdf`,
        whatsappUrl,
      },
    });
  });

  // 1. Open Consult A2 and approve Rx.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/consult/${ENCOUNTER_ID}`);
  await expect(page.getByRole('heading', { name: 'Test Ramesh Verma · 48M' })).toBeVisible();

  // The history shows why a past safety warning was overridden (T-088).
  await page.getByRole('tab', { name: /History/ }).click();
  await expect(
    page.getByText(
      'Allergy warning (penicillin) overridden for Augmentin 625: Tolerated last year',
    ),
  ).toBeVisible();
  await page.getByRole('tab', { name: 'Prescription' }).click();

  await page.getByRole('button', { name: 'Approve, Print & Send' }).click();
  await expect(page.getByText('Prescription v1 approved & saved')).toBeVisible();
  await expect(page.getByTestId('consult-print-share-bar')).toBeVisible();

  await expect(page.getByText('File storage is not set up')).toBeVisible();
  await expect(page.getByText('Prescription v1 approved & saved')).toBeVisible();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => storedPdfs.length).toBe(1);
  expect(
    Buffer.from(storedPdfs[0] ?? '', 'base64')
      .subarray(0, 5)
      .toString(),
  ).toBe('%PDF-');
  await expect(page.getByText('File storage is not set up')).toHaveCount(0);

  // 2. Click Send on WhatsApp -> triggers real client-side @react-pdf/renderer PDF + /share API.
  await page.getByRole('button', { name: 'Send on WhatsApp' }).click();
  await expect(page.getByTestId('rx-share-ready')).toBeVisible({ timeout: 15_000 });

  // Verify real client-side PDF bytes were uploaded.
  expect(uploadedPdfBytes).not.toBeNull();
  const pdfBuf = uploadedPdfBytes as unknown as Buffer;
  expect(pdfBuf.byteLength).toBeGreaterThan(500);
  expect(pdfBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  expect(uploadedLanguage).toBe('en');

  // Verify neutral wa.me link has ZERO PHI and zero PIN in message text.
  const waHref = (await page.getByTestId('rx-whatsapp-link').getAttribute('href')) ?? '';
  expect(waHref).toMatch(/^https:\/\/wa\.me\/919000041978\?text=/);
  const waText = new URL(waHref).searchParams.get('text') ?? '';
  expect(waText).toContain(`/p/rx/${SHARE_TOKEN}`);
  expect(waText).toContain('Arogya Care Clinic');
  expect(waText).not.toContain('Ramesh');
  expect(waText).not.toContain('Verma');
  expect(waText).not.toContain('Dolo');
  expect(waText).not.toContain('Paracetamol');
  expect(waText).not.toContain('Azee');
  expect(waText).not.toContain('Viral Fever');
  expect(waText).not.toContain('1978');

  // 3. Open C2 patient page on apps/public (360x800 mobile viewport) and unlock with PIN 1978.
  await page.route(`**/api/public/rx/${SHARE_TOKEN}/meta`, async (route) => {
    await route.fulfill({
      status: 200,
      json: {
        ok: true,
        clinicName: WORKSPACE.clinic.name,
        expired: false,
        lockedUntil: null,
        language: 'en',
      },
    });
  });
  await page.route(`**/api/public/rx/${SHARE_TOKEN}/verify`, async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as { pin?: string };
    if (body.pin === '1978') {
      await route.fulfill({
        status: 200,
        json: {
          ok: true,
          prescription: {
            id: RX_ID,
            version: 1,
            approvedAt: '2026-12-20T09:35:00.000Z',
            language: 'en',
            clinic: { name: WORKSPACE.clinic.name },
            doctor: {
              name: WORKSPACE.clinic.doctor_name,
              qualifications: WORKSPACE.clinic.doctor_profile.qualifications,
              registrationNumber: WORKSPACE.clinic.doctor_profile.registration_number,
              council: WORKSPACE.clinic.doctor_profile.council,
            },
            patient: {
              fullName: WORKSPACE.patient.full_name,
              ageYears: WORKSPACE.patient.age_years,
              sex: WORKSPACE.patient.sex,
            },
            rx: WORKSPACE.prescription.structured_rx,
          },
          pdfPath: `/api/public/rx/${SHARE_TOKEN}/pdf`,
        },
      });
    } else {
      await route.fulfill({
        status: 401,
        json: { ok: false, code: 'INVALID_PIN', attemptsRemaining: 4 },
      });
    }
  });
  await page.route(`**/api/public/rx/${SHARE_TOKEN}/pdf`, async (route) => {
    expect(route.request().headers()['x-rx-pin']).toBe('1978');
    await route.fulfill({
      status: 200,
      contentType: 'application/pdf',
      body: pdfBuf,
    });
  });

  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`${PUBLIC_ORIGIN}/p/rx/${SHARE_TOKEN}`);
  await expect(page.getByRole('heading', { name: 'Unlock Prescription' })).toBeVisible();
  await expect(page.getByText('Test Ramesh Verma')).toHaveCount(0);

  for (const digit of ['1', '9', '7', '8']) {
    await page.getByRole('button', { name: digit, exact: true }).click();
  }
  await page.getByRole('button', { name: 'Open' }).click();

  await expect(page.getByRole('heading', { name: 'Test Ramesh Verma · 48M' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '1. Dolo 650' })).toBeVisible();
  await expect(page.getByText('1 Morning').first()).toBeVisible();
  await expect(page.getByText('1 Afternoon').first()).toBeVisible();
  await expect(page.getByText('1 Night').first()).toBeVisible();

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Official PDF' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('prescription-v1.pdf');
});
