import { renderToBuffer } from '@react-pdf/renderer';
import { describe, expect, it } from 'vitest';
import {
  MM_TO_PT,
  buildRxPdfDocument,
  computePageMarginsPt,
  ensurePdfDevanagariFont,
  extractRxPdfTextLines,
  splitPdfScriptRuns,
  type RxPdfInput,
} from './index';

const BASE_INPUT: RxPdfInput = {
  clinic: {
    name: 'Arogya Care Clinic',
    city: 'Pune',
    state: 'Maharashtra',
    phone: '+919000011223',
  },
  doctor: {
    name: 'Dr. Ananya Sharma',
    qualifications: ['MBBS', 'MD'],
    registrationNumber: 'MMC-2026-44102',
    council: 'Maharashtra Medical Council',
  },
  patient: {
    fullName: 'Ramesh Verma',
    ageYears: 48,
    sex: 'male',
  },
  issuedAt: '2026-12-19T09:30:00.000Z',
  language: 'en',
  letterhead: {
    mode: 'blank',
    paper_size: 'A4',
    top_margin_mm: 28,
    bottom_margin_mm: 24,
    left_margin_mm: 16,
  },
  rx: {
    chief_complaints: [{ text: 'Fever, dry cough x 3 days', source_quote: null, confidence: null }],
    diagnosis: [
      { text: 'Acute Viral Fever', certainty: 'provisional', source_quote: null, confidence: null },
    ],
    medications: [
      {
        brand: 'Dolo 650',
        generic_salt: 'Paracetamol 650 mg',
        dose: '1 tablet',
        frequency: 'TDS',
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
    advice: [{ text: 'Warm saline gargles and plenty of fluids', source_quote: null }],
    prior_meds_mentioned_not_prescribed: [],
    follow_up: { after_days: 5, condition: 'if fever persists', source_quote: null },
    audio_quality: null,
  },
};

describe('Rx PDF formatting, letterhead margins & generation (T-024)', () => {
  it('produces deterministic English prescription text snapshot (strictly English, no Hindi mixed)', () => {
    const lines = extractRxPdfTextLines(BASE_INPUT);
    expect(lines).toEqual([
      'Arogya Care Clinic',
      'Pune, Maharashtra',
      '+919000011223',
      'Dr. Ananya Sharma · MBBS, MD · Reg. No. MMC-2026-44102',
      'Patient: Ramesh Verma · 48y / M',
      'Date: 19 Dec 2026',
      'Complaints: Fever, dry cough x 3 days',
      'Diagnosis: Acute Viral Fever',
      'Rx',
      '1. Dolo 650',
      '   Paracetamol 650 mg',
      '   1 tablet · 1-1-1 (Thrice daily) · After food · 5 days',
      '2. Azee 500',
      '   Azithromycin 500 mg',
      '   1 tablet · 1-0-0 (Once daily) · After food · 3 days',
      'Investigations: CBC',
      'Advice: Warm saline gargles and plenty of fluids',
      'Follow-up: Review after 5 days · if fever persists',
      'Dr. Ananya Sharma',
      'Reg. No. MMC-2026-44102',
    ]);
    // Strictly one language: zero Devanagari characters in English output.
    expect(lines.join('\n')).not.toMatch(/[\u0900-\u097F]/);
  });

  it('produces deterministic Hindi prescription text snapshot (strictly Hindi labels & instructions)', () => {
    const lines = extractRxPdfTextLines({ ...BASE_INPUT, language: 'hi' });
    expect(lines).toEqual([
      'Arogya Care Clinic',
      'Pune, Maharashtra',
      '+919000011223',
      'Dr. Ananya Sharma · MBBS, MD · पंजीकरण क्र. MMC-2026-44102',
      'मरीज़: Ramesh Verma · 48 वर्ष / पुरुष',
      'दिनांक: 19 दिसंबर 2026',
      'मुख्य लक्षण: Fever, dry cough x 3 days',
      'निदान: Acute Viral Fever',
      'दवाइयां (Rx)',
      '1. Dolo 650',
      '   Paracetamol 650 mg',
      '   1 tablet · 1-1-1 (सुबह, दोपहर, रात) · खाना खाने के बाद · 5 दिन तक',
      '2. Azee 500',
      '   Azithromycin 500 mg',
      '   1 tablet · 1-0-0 (दिन में एक बार) · खाना खाने के बाद · 3 दिन तक',
      'जांच: CBC',
      'सलाह: Warm saline gargles and plenty of fluids',
      'पुनः परामर्श: 5 दिन बाद पुनः दिखाएं · if fever persists',
      'Dr. Ananya Sharma',
      'पंजीकरण क्र. MMC-2026-44102',
    ]);
    // Must not mix English schedule labels like "Thrice daily" or "After food" into Hindi output.
    expect(lines.join('\n')).not.toContain('Thrice daily');
    expect(lines.join('\n')).not.toContain('After food');
  });

  it('prints the visit’s vitals under the patient, in one language, and nothing when none (T-134)', () => {
    const vitals = { bp_systolic: 142, bp_diastolic: 88, pulse_bpm: 86, weight_kg: 72 };
    const patient = { ...BASE_INPUT.patient, vitals };
    const line = (language: 'en' | 'hi') =>
      extractRxPdfTextLines({ ...BASE_INPUT, patient, language }).filter((l) =>
        l.includes('142/88'),
      );
    expect(line('en')).toHaveLength(1);
    expect(line('en')[0]).not.toMatch(/[\u0900-\u097F]/);
    expect(line('hi')).toHaveLength(1);
    expect(extractRxPdfTextLines(BASE_INPUT).join()).not.toContain('142/88');
  });

  it('computes exact mm-to-pt margins and omits clinic header in pre-printed letterhead mode', () => {
    const preprintedMargins = computePageMarginsPt({
      mode: 'preprinted',
      paper_size: 'A5',
      top_margin_mm: 45,
      bottom_margin_mm: 20,
      left_margin_mm: 18,
    });

    expect(preprintedMargins.showClinicHeader).toBe(false);
    expect(preprintedMargins.paperSize).toBe('A5');
    expect(preprintedMargins.paddingTopPt).toBeCloseTo(45 * MM_TO_PT, 1);
    expect(preprintedMargins.paddingBottomPt).toBeCloseTo(20 * MM_TO_PT, 1);
    expect(preprintedMargins.paddingLeftPt).toBeCloseTo(18 * MM_TO_PT, 1);

    const preprintedLines = extractRxPdfTextLines({
      ...BASE_INPUT,
      letterhead: {
        mode: 'preprinted',
        paper_size: 'A5',
        top_margin_mm: 45,
        bottom_margin_mm: 20,
        left_margin_mm: 18,
      },
      calibrationTest: true,
    });
    // Clinic header lines are omitted for pre-printed stationery; calibration ruler is present.
    expect(preprintedLines).not.toContain('Arogya Care Clinic');
    expect(preprintedLines[0]).toContain('Letterhead Margin Calibration Test · A5 · preprinted');
    expect(preprintedLines[1]).toBe('Top: 45 mm | Bottom: 20 mm | Left: 18 mm');
  });

  it('renders a valid binary PDF document with @react-pdf/renderer in English and Hindi', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- @react-pdf/renderer DocumentProps typing
    const enBuffer = await renderToBuffer(buildRxPdfDocument(BASE_INPUT) as any);
    expect(enBuffer.byteLength).toBeGreaterThan(500);
    expect(enBuffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const runs = splitPdfScriptRuns('Ramesh Verma · 48 वर्ष / पुरुष', 'hi');
    expect(runs).toEqual([
      { text: 'Ramesh Verma · 48 ', fontFamily: 'Helvetica' },
      { text: 'वर्ष', fontFamily: 'NotoSansDevanagari' },
      { text: ' / ', fontFamily: 'Helvetica' },
      { text: 'पुरुष', fontFamily: 'NotoSansDevanagari' },
    ]);

    await ensurePdfDevanagariFont();
    const hiDocument = buildRxPdfDocument({ ...BASE_INPUT, language: 'hi' });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- @react-pdf/renderer DocumentProps typing
    const hiBuffer = await renderToBuffer(hiDocument as any);
    expect(hiBuffer.byteLength).toBeGreaterThan(500);
    expect(hiBuffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });
});

describe('logo and address on the letterhead (T-074)', () => {
  /** A 1x1 PNG. */
  const LOGO =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const pages = async (input: RxPdfInput) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- @react-pdf/renderer DocumentProps typing
    const pdf = await renderToBuffer(buildRxPdfDocument(input) as any);
    return {
      count: pdf.toString('latin1').match(/\/Type \/Page\b/g)?.length ?? 0,
      images: pdf.toString('latin1').match(/\/Subtype \/Image/g)?.length ?? 0,
    };
  };

  it.each(['A4', 'A5'] as const)(
    'adds the logo on %s blank paper without a new page',
    async (size) => {
      const plain: RxPdfInput = {
        ...BASE_INPUT,
        clinic: { ...BASE_INPUT.clinic, address: '14 Test Road, Shivajinagar' },
        letterhead: { ...BASE_INPUT.letterhead, paper_size: size },
      };
      const withLogo = { ...plain, clinic: { ...plain.clinic, logoDataUrl: LOGO } };
      const before = await pages(plain);
      const after = await pages(withLogo);
      expect(after.images).toBeGreaterThan(before.images);
      expect(after.count).toBe(before.count);
      expect(extractRxPdfTextLines(withLogo).join('\n')).toContain('14 Test Road, Shivajinagar');
    },
  );

  it('keeps both off pre-printed stationery', async () => {
    const input: RxPdfInput = {
      ...BASE_INPUT,
      clinic: { ...BASE_INPUT.clinic, address: '14 Test Road', logoDataUrl: LOGO },
      letterhead: { ...BASE_INPUT.letterhead, mode: 'preprinted' },
    };
    expect((await pages(input)).images).toBe(0);
    expect(extractRxPdfTextLines(input).join('\n')).not.toContain('14 Test Road');
  });

  it('renders hospital letterhead in Hindi with Devanagari drug count and validity lines (T-157)', async () => {
    await ensurePdfDevanagariFont();
    const input: RxPdfInput = {
      ...BASE_INPUT,
      language: 'hi',
      clinic: {
        ...BASE_INPUT.clinic,
        address: '14 Test Road, Shivajinagar',
        logoDataUrl: LOGO,
      },
      letterhead: {
        ...BASE_INPUT.letterhead,
        style: 'hospital',
        accent_color: 'teal',
        show_emblem: true,
        header_badge: 'MAIN BRANCH\nPUNE',
        doctor_credentials: 'Senior Consultant',
        email: 'desk@example.test',
        opening_hours: 'Mon-Sat 9am-2pm',
        footer_note: '14 Test Road Footer',
        show_drug_count: true,
        valid_days: 7,
      },
    };
    const lines = extractRxPdfTextLines(input).join('\n');
    expect(lines).toContain('MAIN BRANCH\nPUNE');
    expect(lines).toContain('desk@example.test');
    expect(lines).toContain('Senior Consultant');
    expect(lines).toContain('कुल दवाइयाँ: 2');
    expect(lines).toContain('(यह पर्चा 7 दिनों के लिए मान्य है)');
    expect(lines).toContain('14 Test Road Footer');

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- @react-pdf/renderer DocumentProps typing
    const pdf = await renderToBuffer(buildRxPdfDocument(input) as any);
    expect(pdf.byteLength).toBeGreaterThan(500);
    expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('omits hospital banner, badge, contact bar, and footer on preprinted paper (T-157)', async () => {
    const input: RxPdfInput = {
      ...BASE_INPUT,
      clinic: {
        ...BASE_INPUT.clinic,
        address: '14 Test Road',
        logoDataUrl: LOGO,
      },
      letterhead: {
        ...BASE_INPUT.letterhead,
        mode: 'preprinted',
        style: 'hospital',
        header_badge: 'HIDDEN BADGE',
        doctor_credentials: 'Hidden Credentials',
        email: 'hidden@example.test',
        footer_note: 'Hidden Footer',
      },
    };
    expect((await pages(input)).images).toBe(0);
    const lines = extractRxPdfTextLines(input).join('\n');
    expect(lines).not.toContain('HIDDEN BADGE');
    expect(lines).not.toContain('Hidden Credentials');
    expect(lines).not.toContain('hidden@example.test');
    expect(lines).not.toContain('Hidden Footer');
  });
});
