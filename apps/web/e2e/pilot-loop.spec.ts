import { expect, test } from '@playwright/test';
import type { ConsultWorkspaceDto } from '../src/lib/consult-api';
import { idbCounts } from './scribe-harness';
import { createInMemoryScribeServer } from '@clinic-os/dock-ambient-scribe/testing';

// T-025: Full Pilot Loop E2E (synthetic data) + Offline Mid-Recording Drill
// Reception check-in (with DPDP consents) -> Queue -> Consult with recorded synthetic audio
// -> Draft with unspoken null dose -> Resolve null -> Approve -> Client-side PDF -> Neutral wa.me
// -> Public C2 PIN unlock & PDF download -> Verify audio wiped <= 5 min.
// Plus offline drill: Wi-Fi off mid-recording -> encrypted chunks buffered -> tab reload resumes
// -> back online -> extraction completes & audio wiped.
test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
});

const CLINIC_ID = '00000000-0000-4000-8000-0000000000a1';
const USER_ID = '00000000-0000-4000-8000-00000000a0a1';
const DOCTOR_ID = '00000000-0000-4000-8000-00000000d001';
const PATIENT_ID = '00000000-0000-4000-8000-000000000a25';
const ENCOUNTER_ID = '00000000-0000-4000-8000-0000000e2501';
const RX_ID = '00000000-0000-4000-8000-0000000025r1';
const SHARE_TOKEN = '000000000000400080000000000000a1.PilotOpaqueToken12345678901234';
const PUBLIC_ORIGIN = 'http://localhost:5175';

const PATIENT = {
  id: PATIENT_ID,
  full_name: 'Test Aarav Mehta',
  phone: '+919820194821',
  age_years: 42,
  sex: 'male' as const,
  weight_kg: 70,
  abha_number: null,
  allergies: [] as string[],
  ambient_consent_granted: true,
  whatsapp_consent_granted: true,
  consent_language: 'en' as const,
};

const EMPTY_RX = {
  audio_quality: null,
  chief_complaints: [],
  diagnosis: [],
  medications: [],
  investigations: [],
  advice: [],
  follow_up: null,
  prior_meds_mentioned_not_prescribed: [],
};

function makeExtractedScribeDraft() {
  return {
    version: 1,
    provider: 'mock',
    moved_to_prior_meds: 0,
    approvable_as_is: false,
    alerts: [],
    rx: {
      audio_quality: 'ok',
      chief_complaints: [
        {
          text: 'Fever and body ache x 2 days',
          source_quote: 'Do din se bukhar aur badan dard hai',
          confidence: 0.94,
        },
      ],
      diagnosis: [
        {
          text: 'Acute Viral Fever',
          certainty: 'provisional',
          source_quote: 'Viral fever lag raha hai',
          confidence: 0.9,
        },
      ],
      medications: [
        {
          brand: 'Dolo 650 Tab',
          generic_salt: 'Paracetamol 650 mg',
          // Unspoken dose intentionally null: doctor MUST resolve before Approve unlocks.
          dose: null,
          frequency: '1-1-1',
          duration: { value: 5, unit: 'days' },
          route: 'oral',
          instructions: 'after food',
          source_quote: 'Dolo 650 subah dopahar raat paanch din',
          confidence: 0.95,
        },
      ],
      investigations: [{ name: 'CBC', source_quote: 'CBC karwa lijiye' }],
      advice: [
        { text: 'Rest and plenty of fluids', source_quote: 'Aaram kijiye aur paani pijiye' },
      ],
      follow_up: { after_days: 3, condition: null, source_quote: 'Teen din baad milna' },
      prior_meds_mentioned_not_prescribed: [],
    },
    review: [
      {
        status: 'GREEN',
        flags: [],
        grounding: { overlap: 0.96, speaker: 'doctor' },
        needs_doctor_input: ['dose'],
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
    ],
  };
}

function makeWorkspace(): ConsultWorkspaceDto {
  return {
    encounter: {
      id: ENCOUNTER_ID,
      token_number: 25,
      status: 'in_consult',
      vitals: { bp: '124/80', temp_f: 100.4, weight_kg: 70 },
      created_at: '2026-12-21T09:00:00.000Z',
    },
    patient: {
      id: PATIENT.id,
      full_name: PATIENT.full_name,
      phone: PATIENT.phone,
      age_years: PATIENT.age_years,
      sex: PATIENT.sex,
      weight_kg: PATIENT.weight_kg,
      abha_number: PATIENT.abha_number,
      allergies: [],
    },
    clinic: {
      id: CLINIC_ID,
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
        qualifications: ['MBBS', 'MD'],
        registration_number: 'MMC-2026-44102',
        council: 'Maharashtra Medical Council',
        specialty: 'General Medicine',
        signature_url: null,
      },
    },
    prescription: {
      id: RX_ID,
      version: 1,
      status: 'draft',
      structured_rx: EMPTY_RX,
      ai_draft_rx: null,
      approved_at: null,
      approved_by: null,
    },
    safety_alerts: [],
    missing: [],
    ambient_consent_granted: true,
    scribe_mode: 'ambient',
    history: [],
  };
}

test.describe('T-025 Pilot Hardening: Full Pilot Loop & Offline Drill', () => {
  test('full synthetic pilot loop: reception check-in -> queue -> consult audio -> resolve nulls -> approve -> PDF -> wa.me/c2 -> audio wiped <= 5 min', async ({
    page,
  }) => {
    const {
      fetch: scribeFetch,
      storage,
      store,
    } = createInMemoryScribeServer({
      clinicId: CLINIC_ID,
      userId: USER_ID,
      encounterIds: [ENCOUNTER_ID],
    });

    const inCabin: Record<string, unknown>[] = [];
    const waiting: Record<string, unknown>[] = [];
    let uploadedPdfBytes: Buffer | null = null;
    const captured: { approvedRx: { medications?: Array<{ dose?: string | null }> } | null } = {
      approvedRx: null,
    };

    await page.route('**/api/docks', async (route) => {
      await route.fulfill({
        status: 200,
        json: { ok: true, enabled: ['reception-queue', 'ambient-scribe', 'quick-dictate'] },
      });
    });

    await page.route('**/api/realtime/stream', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: 'event: connected\ndata: {"type":"connected"}\n\n',
      });
    });

    await page.route('**/api/d/reception-queue/**', async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace('/api/d/reception-queue', '');
      const method = route.request().method();

      if (path === '/stream') {
        await route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          body: 'event: connected\ndata: {"type":"connected","version":0}\n\n',
        });
        return;
      }

      if (path === '/state' && method === 'GET') {
        await route.fulfill({
          status: 200,
          json: {
            ok: true,
            settings: {
              default_fee_inr: 500,
              token_prefix: 'A',
              consent_notice_version: '2026-12-v1',
              require_ambient_consent: true,
            },
            doctors: [{ id: DOCTOR_ID, name: 'Dr. Ananya Sharma' }],
            in_cabin: inCabin,
            waiting,
            print_tray: [],
            stats: {
              total_waiting: waiting.length,
              in_cabin_count: inCabin.length,
              avg_wait_minutes: 2,
            },
          },
        });
        return;
      }

      if (path === '/patients/search' && method === 'POST') {
        const { q } = route.request().postDataJSON() as { q: string };
        await route.fulfill({
          status: 200,
          json: { patients: q.includes('98201') ? [PATIENT] : [] },
        });
        return;
      }

      if (path === '/check-in' && method === 'POST') {
        const payload = route.request().postDataJSON() as {
          fee_status: string;
          consent: { ambient_recording: boolean; whatsapp_rx: boolean };
        };
        waiting.push({
          encounter_id: ENCOUNTER_ID,
          patient_id: PATIENT.id,
          doctor_id: DOCTOR_ID,
          token_number: 25,
          status: 'waiting',
          queue_position: 0,
          vitals: {},
          created_at: '2026-12-21T09:00:00.000Z',
          patient_name: PATIENT.full_name,
          patient_age_years: PATIENT.age_years,
          patient_sex: PATIENT.sex,
          patient_phone: PATIENT.phone,
          allergies: [],
          fee_status: payload.fee_status,
          fee_amount_paise: 50000,
          consent_ambient: payload.consent.ambient_recording,
          consent_whatsapp: payload.consent.whatsapp_rx,
          consent_language: 'en',
        });
        await route.fulfill({
          status: 201,
          json: { ok: true, encounter_id: ENCOUNTER_ID, patient_id: PATIENT.id, token_number: 25 },
        });
        return;
      }

      if (path.endsWith('/call-next') && method === 'POST') {
        const [picked] = waiting.splice(0, 1);
        if (picked) {
          inCabin.splice(0, inCabin.length, {
            ...picked,
            status: 'in_consult',
            queue_position: null,
          });
        }
        await route.fulfill({ status: 200, json: { ok: true } });
        return;
      }

      await route.continue();
    });

    await page.route('**/api/d/ambient-scribe/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const body = req.postDataBuffer();
      const res = await scribeFetch(url.pathname, {
        method: req.method(),
        headers: req.headers(),
        ...(body ? { body: new Uint8Array(body) } : {}),
      });
      if (url.pathname.endsWith('/finish') && res.status === 200) {
        // Real inMemoryScribeServer already extracted & wiped storage; enrich returned draft with an
        // unspoken null dose so we exercise the clinical null-dose block + doctor resolution gate.
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, draft: makeExtractedScribeDraft() }),
        });
        return;
      }
      await route.fulfill({
        status: res.status,
        headers: Object.fromEntries(res.headers.entries()),
        body: Buffer.from(await res.arrayBuffer()),
      });
    });

    const workspace = makeWorkspace();

    await page.route('**/api/consult/queue', async (route) => {
      await route.fulfill({
        status: 200,
        json: {
          ok: true,
          items: [
            {
              encounter_id: ENCOUNTER_ID,
              token_number: 25,
              status: 'in_consult',
              queue_position: 1,
              created_at: workspace.encounter.created_at,
              patient: {
                id: PATIENT.id,
                full_name: PATIENT.full_name,
                age_years: PATIENT.age_years,
                sex: PATIENT.sex,
                allergies: [],
              },
            },
          ],
        },
      });
    });

    await page.route(`**/api/consult/${ENCOUNTER_ID}`, async (route) => {
      await route.fulfill({ status: 200, json: { ok: true, workspace } });
    });

    await page.route(`**/api/consult/${ENCOUNTER_ID}/safety-check`, async (route) => {
      await route.fulfill({
        status: 200,
        json: { ok: true, alerts: [], missing: [], matchedDrugIds: ['d1'], approvable: true },
      });
    });

    await page.route(`**/api/consult/${ENCOUNTER_ID}/draft`, async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as { rx: unknown };
      await route.fulfill({
        status: 200,
        json: {
          ok: true,
          prescription: {
            id: RX_ID,
            version: 1,
            status: 'draft',
            structured_rx: body.rx,
            approved_at: null,
            approved_by: null,
          },
          safety_alerts: [],
          missing: [],
        },
      });
    });

    await page.route(`**/api/consult/${ENCOUNTER_ID}/approve`, async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as {
        rx: { medications?: Array<{ dose?: string | null }> };
      };
      captured.approvedRx = body.rx;
      await route.fulfill({
        status: 200,
        json: {
          ok: true,
          prescription: {
            id: RX_ID,
            version: 1,
            status: 'approved',
            structured_rx: body.rx,
            edit_diff: { had_ai_draft: true },
            approved_at: '2026-12-21T09:10:00.000Z',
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

    await page.route(`**/api/rx/${RX_ID}/share`, async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as { pdfBase64?: string };
      uploadedPdfBytes = body.pdfBase64 ? Buffer.from(body.pdfBase64, 'base64') : null;
      const sharePath = `/p/rx/${SHARE_TOKEN}`;
      const shareUrl = `${PUBLIC_ORIGIN}${sharePath}`;
      const msg = `Your prescription from Arogya Care Clinic is ready. View & download: ${shareUrl}`;
      await route.fulfill({
        status: 201,
        json: {
          ok: true,
          token: SHARE_TOKEN,
          sharePath,
          shareUrl,
          expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
          language: 'en',
          pinHint: 'Last 4 digits of registered phone',
          pdfStorageKey: `clinics/${CLINIC_ID}/rx/${RX_ID}/v1.pdf`,
          whatsappUrl: `https://wa.me/919820194821?text=${encodeURIComponent(msg)}`,
        },
      });
    });

    // ── 1. Reception check-in -> Queue -> Call Next ──
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/reception-queue?docks=reception-queue,ambient-scribe,quick-dictate');
    await expect(page.locator('[data-dock-page="reception-queue"]')).toBeVisible();
    await expect(page.getByText('No patients waiting')).toBeVisible();

    await page.keyboard.press('n');
    await page.getByLabel('Phone or name').fill('9820194821');
    await page.getByRole('radio', { name: 'Test, 42M' }).click();
    await page.getByRole('checkbox', { name: /Voice scribe consent/ }).check();
    await page.getByRole('checkbox', { name: /on WhatsApp/ }).check();
    await page.getByRole('button', { name: 'Give token' }).click();

    await expect(page.getByTestId('waiting-queue-list')).toContainText('Test Aarav Mehta, 42M');
    await page.getByRole('button', { name: 'Call next' }).click();
    await expect(page.getByTestId('in-cabin-card')).toContainText('Test Aarav Mehta, 42M');

    // ── 2. Consult A2 -> Record synthetic audio -> Finish -> Wipe <= 5 min -> Draft with null dose ──
    await page.goto(
      `/consult/${ENCOUNTER_ID}?docks=reception-queue,ambient-scribe,quick-dictate&scribe_vad=off`,
    );
    await expect(page.getByRole('heading', { name: 'Test Aarav Mehta · 42M' })).toBeVisible();

    await page.getByRole('button', { name: 'Start Recording' }).click();
    await expect(page.locator('[data-scribe-phase="recording"]')).toBeVisible();
    await page.waitForTimeout(1_200);
    await page.getByRole('button', { name: 'Finish' }).click();

    await expect(page.getByText(/Draft ready:.*The audio has been deleted\./)).toBeVisible();
    await expect(page.locator('[data-med-row="0"]')).toContainText('Dolo 650 Tab');
    // Verified immediate wipe (<= 5 min ceiling): zero audio objects in storage & zero IDB rows.
    expect(await storage.list('scribe-audio/')).toEqual([]);
    expect(await idbCounts(page)).toEqual({ sessions: 0, chunks: 0 });
    expect(store.audit.map((a) => a.metadata.reason)).toEqual(['extracted']);

    // ── 3. Resolve unspoken null dose -> Approve, Print & Send -> Client PDF -> Neutral wa.me ──
    const approveBtn = page.getByRole('button', { name: 'Approve, Print & Send' });
    await expect(approveBtn).toBeDisabled();
    await expect(page.getByText('1 missing dose')).toBeVisible();

    await page.locator('[data-missing-field="dose"]').click();
    await page
      .getByRole('listbox', { name: 'Dose options' })
      .getByRole('button', { name: '1 tablet', exact: true })
      .click();
    await expect(approveBtn).toBeEnabled();

    await approveBtn.click();
    await expect(page.getByText('Prescription v1 approved & saved')).toBeVisible();
    expect(captured.approvedRx?.medications?.[0]?.dose).toBe('1 tablet');
    await expect(page.getByTestId('consult-print-share-bar')).toBeVisible();

    await page.getByRole('button', { name: 'Send via WhatsApp' }).click();
    await expect(page.getByTestId('rx-share-ready')).toBeVisible({ timeout: 15_000 });

    expect(uploadedPdfBytes).not.toBeNull();
    const pdfBuf = uploadedPdfBytes as unknown as Buffer;
    expect(pdfBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const waHref = (await page.getByTestId('rx-whatsapp-link').getAttribute('href')) ?? '';
    const waText = new URL(waHref).searchParams.get('text') ?? '';
    expect(waText).toContain(`/p/rx/${SHARE_TOKEN}`);
    expect(waText).not.toContain('Aarav');
    expect(waText).not.toContain('Dolo');
    expect(waText).not.toContain('4821');

    // ── 4. Public C2 PIN gate -> Unlock with 4821 -> Official PDF download ──
    await page.route(`**/api/public/rx/${SHARE_TOKEN}/meta`, async (route) => {
      await route.fulfill({
        status: 200,
        json: {
          ok: true,
          clinicName: 'Arogya Care Clinic',
          expired: false,
          lockedUntil: null,
          language: 'en',
        },
      });
    });
    await page.route(`**/api/public/rx/${SHARE_TOKEN}/verify`, async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as { pin?: string };
      if (body.pin === '4821') {
        await route.fulfill({
          status: 200,
          json: {
            ok: true,
            prescription: {
              id: RX_ID,
              version: 1,
              approvedAt: '2026-12-21T09:10:00.000Z',
              language: 'en',
              clinic: { name: 'Arogya Care Clinic' },
              doctor: {
                name: 'Dr. Ananya Sharma',
                qualifications: ['MBBS', 'MD'],
                registrationNumber: 'MMC-2026-44102',
                council: 'Maharashtra Medical Council',
              },
              patient: {
                fullName: PATIENT.full_name,
                ageYears: PATIENT.age_years,
                sex: PATIENT.sex,
              },
              rx: captured.approvedRx,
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
      expect(route.request().headers()['x-rx-pin']).toBe('4821');
      await route.fulfill({ status: 200, contentType: 'application/pdf', body: pdfBuf });
    });

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`${PUBLIC_ORIGIN}/p/rx/${SHARE_TOKEN}`);
    await expect(page.getByRole('heading', { name: 'Unlock Prescription' })).toBeVisible();
    await expect(page.getByText('Test Aarav Mehta')).toHaveCount(0);

    for (const digit of ['4', '8', '2', '1']) {
      await page.getByRole('button', { name: digit, exact: true }).click();
    }
    await page.getByRole('button', { name: 'Open' }).click();

    await expect(page.getByRole('heading', { name: 'Test Aarav Mehta · 42M' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '1. Dolo 650 Tab' })).toBeVisible();

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download Official PDF' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('prescription-v1.pdf');
  });

  test('offline drill in /consult: Wi-Fi off mid-recording -> encrypted chunks buffered -> tab reload resumes -> back online -> extraction & wipe', async ({
    page,
  }) => {
    const {
      fetch: scribeFetch,
      storage,
      store,
    } = createInMemoryScribeServer({
      clinicId: CLINIC_ID,
      userId: USER_ID,
      encounterIds: [ENCOUNTER_ID],
    });
    let online = true;
    const workspace = makeWorkspace();

    await page.route('**/api/docks', async (route) => {
      await route.fulfill({ status: 200, json: { ok: true, enabled: ['ambient-scribe'] } });
    });
    await page.route('**/api/realtime/stream', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: 'event: connected\ndata: {"type":"connected"}\n\n',
      });
    });
    await page.route('**/api/consult/queue', async (route) => {
      await route.fulfill({ status: 200, json: { ok: true, items: [] } });
    });
    await page.route(`**/api/consult/${ENCOUNTER_ID}`, async (route) => {
      await route.fulfill({ status: 200, json: { ok: true, workspace } });
    });
    await page.route(`**/api/consult/${ENCOUNTER_ID}/safety-check`, async (route) => {
      await route.fulfill({
        status: 200,
        json: { ok: true, alerts: [], missing: [], matchedDrugIds: [], approvable: true },
      });
    });
    await page.route(`**/api/consult/${ENCOUNTER_ID}/draft`, async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as { rx: unknown };
      await route.fulfill({
        status: 200,
        json: {
          ok: true,
          prescription: {
            id: RX_ID,
            version: 1,
            status: 'draft',
            structured_rx: body.rx,
            approved_at: null,
            approved_by: null,
          },
          safety_alerts: [],
          missing: [],
        },
      });
    });
    await page.route('**/api/d/ambient-scribe/**', async (route) => {
      if (!online) return route.abort('internetdisconnected');
      const req = route.request();
      const url = new URL(req.url());
      const body = req.postDataBuffer();
      const res = await scribeFetch(url.pathname, {
        method: req.method(),
        headers: req.headers(),
        ...(body ? { body: new Uint8Array(body) } : {}),
      });
      await route.fulfill({
        status: res.status,
        headers: Object.fromEntries(res.headers.entries()),
        body: Buffer.from(await res.arrayBuffer()),
      });
    });

    await page.goto(`/consult/${ENCOUNTER_ID}?docks=ambient-scribe&scribe_vad=off`);
    await expect(page.getByRole('heading', { name: 'Test Aarav Mehta · 42M' })).toBeVisible();

    // Start recording online, then drop Wi-Fi mid-recording -> Pause closes segment into encrypted IndexedDB buffer.
    await page.getByRole('button', { name: 'Start Recording' }).click();
    await expect(page.locator('[data-scribe-phase="recording"]')).toBeVisible();
    await page.waitForTimeout(400);
    online = false;
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await page.waitForTimeout(1_000);
    await page.getByRole('button', { name: 'Pause recording' }).click();

    await expect.poll(async () => (await idbCounts(page)).chunks).toBe(1);
    expect(await storage.list('scribe-audio/')).toEqual([]);

    // Tab reload resumes paused session from IndexedDB without losing encrypted audio.
    await page.reload();
    await expect(page.locator('[data-scribe-phase="paused"]')).toBeVisible();
    await expect(page.getByText('Paused')).toBeVisible();

    // Back online -> buffered chunk uploads -> Finish extracts draft into /consult & wipes audio.
    online = true;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(async () => (await idbCounts(page)).chunks, { timeout: 40_000 }).toBe(0);
    expect((await storage.list('scribe-audio/')).length).toBe(1);

    await page.getByRole('button', { name: 'Finish' }).click();
    await expect(page.getByText(/Draft ready:/)).toBeVisible();
    await expect(page.locator('[data-med-row="0"]')).toBeVisible();
    expect(await storage.list('scribe-audio/')).toEqual([]);
    expect(await idbCounts(page)).toEqual({ sessions: 0, chunks: 0 });
    expect(store.audit.map((a) => a.metadata.reason)).toEqual(['extracted']);
  });
});
