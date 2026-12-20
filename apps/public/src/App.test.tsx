import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { buildFollowUpIcs, type PatientRxCardData } from './rx-card/format';

const SAMPLE_CARD: PatientRxCardData = {
  id: '00000000-0000-4000-8000-000000000001',
  version: 1,
  approvedAt: '2026-12-19T09:30:00.000Z',
  language: 'en',
  clinic: { name: 'Arogya Care Clinic' },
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
  pdfPath: '/api/public/rx/test-token/pdf',
  rx: {
    chief_complaints: [{ text: 'Fever x 3d', source_quote: null, confidence: null }],
    diagnosis: [{ text: 'Acute Viral Fever', certainty: 'provisional', source_quote: null, confidence: null }],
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
};

describe('public App (T-024)', () => {
  it('renders the root landing heading', () => {
    expect(renderToString(<App initialPath="/" />)).toContain('Hello from public');
  });

  it('renders the C2 PIN gate on /p/rx/:token with zero PHI before unlock', () => {
    const html = renderToString(
      <App
        initialPath="/p/rx/sample-opaque-token-12345678901234567890"
        initialRxMeta={{
          clinicName: 'Arogya Care Clinic',
          expired: false,
          lockedUntil: null,
          language: 'en',
        }}
      />,
    );
    expect(html).toContain('Arogya Care Clinic');
    expect(html).toContain('Unlock Prescription');
    expect(html).toContain('Enter last 4 digits of your phone or issued PIN');
    expect(html).not.toContain('Ramesh Verma');
    expect(html).not.toContain('Dolo 650');
  });

  it('renders the unlocked C2 Patient Rx Card in English (strictly one language)', () => {
    const html = renderToString(
      <App initialPath="/p/rx/sample-token" initialRxCard={SAMPLE_CARD} />,
    );
    expect(html).toContain('Ramesh Verma · 48M');
    expect(html).toContain('Dr. Ananya Sharma');
    expect(html).toContain('1. Dolo 650');
    expect(html).toContain('Paracetamol 650 mg');
    expect(html).toContain('1 Morning');
    expect(html).toContain('1 Afternoon');
    expect(html).toContain('1 Night');
    expect(html).toContain('Take after food · For 5 days');
    expect(html).toContain('Add Follow-up to Calendar');
    expect(html).toContain('Download Official PDF');
    expect(html).not.toContain('खाना खाने के बाद');
  });

  it('renders the unlocked C2 Patient Rx Card in Hindi (strictly one language)', () => {
    const html = renderToString(
      <App
        initialPath="/p/rx/sample-token"
        initialRxCard={{ ...SAMPLE_CARD, language: 'hi' }}
      />,
    );
    expect(html).toContain('1 सुबह');
    expect(html).toContain('1 दोपहर');
    expect(html).toContain('1 रात');
    expect(html).toContain('खाना खाने के बाद लें · 5 दिन तक');
    expect(html).toContain('आधिकारिक PDF डाउनलोड करें');
    expect(html).not.toContain('Take after food');
  });

  it('builds a valid zero-PHI follow-up .ics calendar file', () => {
    const ics = buildFollowUpIcs({
      clinicName: 'Arogya Care Clinic',
      doctorName: 'Dr. Ananya Sharma',
      afterDays: 5,
      issuedAt: '2026-12-19T09:30:00.000Z',
    });
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('DTSTART;VALUE=DATE:20261224');
    expect(ics).toContain('SUMMARY:Follow-up visit — Arogya Care Clinic');
    expect(ics).not.toContain('Ramesh');
    expect(ics).not.toContain('Paracetamol');
  });
});
