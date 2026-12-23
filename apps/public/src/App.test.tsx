import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { calculateMonthlyTotal, formatInr } from './landing/demoData';
import { formatClinicNameFromSlug } from './privacy/format';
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
    diagnosis: [
      { text: 'Acute Viral Fever', certainty: 'provisional', source_quote: null, confidence: null },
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
};

describe('public App (T-024)', () => {
  it('renders the C1 minimalist landing hero at /', () => {
    const html = renderToString(<App initialPath="/" />);
    expect(html).toContain('Talk naturally. Prescription printed');
    expect(html).toContain('Ramesh Verma · 48M');
    expect(html).toContain('Dolo 650');
    expect(html).toContain('Toggle Only What You Need');
    expect(html).toContain('₹2,499');
    expect(html).not.toContain('fonts.googleapis.com');
    expect(html).not.toContain('material-symbols');
    expect(html).not.toContain('cdn.tailwindcss.com');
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
      <App initialPath="/p/rx/sample-token" initialRxCard={{ ...SAMPLE_CARD, language: 'hi' }} />,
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

describe('public App C1 landing & C5 privacy card (T-038)', () => {
  it('calculates dock configurator monthly totals deterministically', () => {
    expect(calculateMonthlyTotal([])).toBe(1499);
    expect(calculateMonthlyTotal(['reception-queue'])).toBe(2499);
    expect(calculateMonthlyTotal(['reception-queue', 'mini-pharmacy'])).toBe(3099);
    expect(calculateMonthlyTotal(['reception-queue', 'mini-pharmacy', 'lab-lite'])).toBe(3599);
    expect(formatInr(3599)).toBe('₹3,599');
  });

  it('formats clinic slugs cleanly into display names', () => {
    expect(formatClinicNameFromSlug('arogya-care')).toBe('Arogya Care');
    expect(formatClinicNameFromSlug('sunrise_health-clinic')).toBe('Sunrise Health Clinic');
    expect(formatClinicNameFromSlug('---')).toBe('Arogya Care Clinic');
  });

  it('renders /p/privacy/:slug in English only (strictly single language)', () => {
    const html = renderToString(
      <App initialPath="/p/privacy/arogya-care-clinic" initialPrivacyLanguage="en" />,
    );
    expect(html).toContain('Arogya Care Clinic');
    expect(html).toContain('Patient Privacy Promise');
    expect(html).toContain('Consultation audio is automatically deleted within 5 minutes.');
    expect(html).toContain('All health records stay encrypted in India (Mumbai).');
    expect(html).not.toContain('रोगी गोपनीयता आश्वासन');
    expect(html).not.toContain('परामर्श ऑडियो 5 मिनट');
  });

  it('renders /p/privacy/:slug in Hindi only (strictly single language)', () => {
    const html = renderToString(
      <App initialPath="/p/privacy/arogya-care-clinic" initialPrivacyLanguage="hi" />,
    );
    expect(html).toContain('Arogya Care Clinic');
    expect(html).toContain('रोगी गोपनीयता आश्वासन');
    expect(html).toContain('परामर्श ऑडियो 5 मिनट के भीतर स्वतः हटा दिया जाता है।');
    expect(html).toContain('सभी स्वास्थ्य रिकॉर्ड भारत (मुंबई) में एन्क्रिप्टेड और सुरक्षित रहते हैं।');
    expect(html).not.toContain('Patient Privacy Promise');
    expect(html).not.toContain('Consultation audio is automatically deleted within 5 minutes.');
  });
});

describe('public App C4 QR self check-in (T-043)', () => {
  it('renders /p/checkin/:slug in English only with unbundled consents', () => {
    const html = renderToString(
      <App
        initialPath="/p/checkin/arogya-care-clinic"
        initialCheckinLanguage="en"
        initialCheckinMeta={{
          name: 'Arogya Care',
          slug: 'arogya-care-clinic',
          city: 'Pune',
          state: 'Maharashtra',
          tokenPrefix: 'A',
          symptomChips: ['Fever', 'Cough / Cold', 'Follow-up'],
        }}
      />,
    );
    expect(html).toContain('Arogya Care · Check-In');
    expect(html).toContain('Quick Self Check-In');
    expect(html).toContain('I consent to digital prescription');
    expect(html).not.toContain('त्वरित सेल्फ चेक-इन');
  });

  it('renders /p/checkin/:slug in Hindi only and displays issued token card', () => {
    const html = renderToString(
      <App
        initialPath="/p/checkin/arogya-care-clinic"
        initialCheckinLanguage="hi"
        initialCheckinToken={{
          token: 'A-18',
          tokenNumber: 18,
          estimatedWaitMinutes: 15,
          displayName: 'Ramesh',
        }}
      />,
    );
    expect(html).toContain('A-18');
    expect(html).toContain('चेक-इन हो गया');
    expect(html).toContain('आपका टोकन नंबर');
    expect(html).not.toContain('Your Token Number');
  });
});

describe('public App C3 Waiting Room TV Board (T-044)', () => {
  it('renders /p/tv/:deviceCode with Now Serving token, next 5 waiting tokens, and privacy masking', () => {
    const html = renderToString(
      <App
        initialPath="/p/tv/tv-000000000000400080000000000000a1-demo0001"
        initialTvBoard={{
          deviceCode: 'tv-000000000000400080000000000000a1-demo0001',
          clinic: {
            name: 'Arogya Care Clinic',
            slug: 'arogya-care-clinic',
            cabinLabel: 'Cabin 1',
            doctorDisplay: 'Dr. Ananya Sharma',
          },
          settings: {
            showPatientName: false,
            showQrFooter: true,
            qrCheckinPath: '/p/checkin/arogya-care-clinic',
            tokenPrefix: 'A',
          },
          nowServing: {
            token: 'A-14',
            tokenNumber: 14,
            displayName: 'Ramesh',
            cabinLabel: 'Cabin 1',
          },
          nextTokens: [
            { token: 'A-15', tokenNumber: 15, displayName: 'Sunita' },
            { token: 'A-16', tokenNumber: 16, displayName: null },
          ],
        }}
      />,
    );
    expect(html).toContain('Arogya Care Clinic');
    expect(html).toContain('Now Serving');
    expect(html).toContain('अब आपकी बारी है');
    expect(html).toContain('A-14');
    expect(html).toContain('A-15');
    expect(html).toContain('अगले टोकन');
    expect(html).toContain('QR: /p/checkin/arogya-care-clinic');
    // showPatientName is false -> must never render patient names even if present in input
    expect(html).not.toContain('Ramesh');
    expect(html).not.toContain('Sunita');
  });

  it('shows safe first names when showPatientName is true', () => {
    const html = renderToString(
      <App
        initialPath="/p/tv/tv-000000000000400080000000000000a1-demo0001"
        initialTvBoard={{
          deviceCode: 'tv-000000000000400080000000000000a1-demo0001',
          clinic: {
            name: 'Arogya Care Clinic',
            slug: 'arogya-care-clinic',
            cabinLabel: 'Cabin 1',
            doctorDisplay: 'Dr. Ananya Sharma',
          },
          settings: {
            showPatientName: true,
            showQrFooter: false,
            qrCheckinPath: null,
            tokenPrefix: 'A',
          },
          nowServing: {
            token: 'A-14',
            tokenNumber: 14,
            displayName: 'Ramesh',
            cabinLabel: 'Cabin 1',
          },
          nextTokens: [{ token: 'A-15', tokenNumber: 15, displayName: 'Sunita' }],
        }}
      />,
    );
    expect(html).toContain('Ramesh · Cabin 1');
    expect(html).toContain('Sunita');
    expect(html).not.toContain('Scan QR at reception desk');
  });
});

describe('public App C5 Online Booking (T-046)', () => {
  it('renders /p/book/:slug with 3-tap Date → Slot → WhatsApp flow and Privacy tab link', () => {
    const html = renderToString(
      <App
        initialPath="/p/book/arogya-care-clinic"
        initialBookingMeta={{
          clinic: {
            name: 'Arogya Care Clinic',
            slug: 'arogya-care-clinic',
            city: 'Pune',
            state: 'MH',
          },
          doctors: [
            {
              id: '00000000-0000-4000-8000-000000000d01',
              name: 'Dr. Ananya Sharma',
              specialty: 'General Medicine',
            },
          ],
          days: ['2026-12-22', '2026-12-23'],
          slots: [
            {
              doctorId: '00000000-0000-4000-8000-000000000d01',
              doctorName: 'Dr. Ananya Sharma',
              specialty: 'General Medicine',
              slotDate: '2026-12-22',
              slotTime: '10:30',
              slotTimeLabel: '10:30 AM',
              durationMins: 30,
            },
            {
              doctorId: '00000000-0000-4000-8000-000000000d01',
              doctorName: 'Dr. Ananya Sharma',
              specialty: 'General Medicine',
              slotDate: '2026-12-22',
              slotTime: '11:00',
              slotTimeLabel: '11:00 AM',
              durationMins: 30,
            },
          ],
        }}
      />,
    );
    expect(html).toContain('Arogya Care Clinic');
    expect(html).toContain('Book Appointment');
    expect(html).toContain('1. Choose Date');
    expect(html).toContain('2. Choose Time Slot');
    expect(html).toContain('3. Your WhatsApp Number');
    expect(html).toContain('10:30 AM');
    expect(html).toContain('href="/p/privacy/arogya-care-clinic"');
    expect(html).not.toContain('fonts.googleapis.com');
    expect(html).not.toContain('cdn.tailwindcss.com');
  });

  it('renders booking confirmation card cleanly', () => {
    const html = renderToString(
      <App
        initialPath="/p/book/arogya-care-clinic"
        initialBookingConfirmation={{
          bookingId: '00000000-0000-4000-8000-000000000801',
          clinicName: 'Arogya Care Clinic',
          doctorName: 'Dr. Ananya Sharma',
          slotDate: '2026-12-22',
          slotTime: '10:30',
          slotTimeLabel: '10:30 AM',
          durationMins: 30,
          status: 'booked',
        }}
      />,
    );
    expect(html).toContain('Appointment Confirmed');
    expect(html).toContain('Dr. Ananya Sharma');
    expect(html).toContain('10:30 AM');
  });
});
