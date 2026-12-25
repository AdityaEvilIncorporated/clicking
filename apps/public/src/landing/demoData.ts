export interface DemoMedication {
  brand: string;
  genericSalt: string;
  schedule: string;
  timing: string;
  duration: string;
}

export interface DemoScenario {
  id: string;
  label: string;
  patientLabel: string;
  medications: DemoMedication[];
}

/** Made-up sample prescriptions — zero real patient data, zero network/AI calls. */
export const DEMO_SCENARIOS: readonly DemoScenario[] = [
  {
    id: 'fever-cough',
    label: 'Fever & Cough',
    patientLabel: 'Ramesh Verma · 48M',
    medications: [
      {
        brand: 'Dolo 650',
        genericSalt: 'Paracetamol 650mg',
        schedule: '1-1-1',
        timing: 'After food',
        duration: '5 days',
      },
      {
        brand: 'Azee 500',
        genericSalt: 'Azithromycin 500mg',
        schedule: '1-0-0',
        timing: 'After food',
        duration: '3 days',
      },
    ],
  },
  {
    id: 'acidity',
    label: 'Acidity',
    patientLabel: 'Meena Iyer · 36F',
    medications: [
      {
        brand: 'Pan 40',
        genericSalt: 'Pantoprazole 40mg',
        schedule: '1-0-0',
        timing: 'Before food',
        duration: '7 days',
      },
      {
        brand: 'Digene Syrup',
        genericSalt: 'Antacid oral suspension',
        schedule: '0-0-1',
        timing: 'After dinner',
        duration: '5 days',
      },
    ],
  },
  {
    id: 'allergic-cold',
    label: 'Allergic Cold',
    patientLabel: 'Arjun Nair · 29M',
    medications: [
      {
        brand: 'Montair LC',
        genericSalt: 'Montelukast + Levocetirizine',
        schedule: '0-0-1',
        timing: 'After food',
        duration: '5 days',
      },
      {
        brand: 'Otrivin Adult',
        genericSalt: 'Xylometazoline 0.1%',
        schedule: 'SOS',
        timing: 'Nasal drops',
        duration: '3 days',
      },
    ],
  },
] as const;

const DEMO_MESSAGE = encodeURIComponent("Hi Soma team, I'd like a demo and pricing for my clinic.");

/**
 * No number is built in: until one is published, WhatsApp asks who to send it to. wa.me needs the
 * country code, so a ten-digit Indian number gets 91.
 */
export function whatsappDemoHref(phone: string | null): string {
  let digits = (phone ?? '').replace(/\D/g, '').replace(/^0+/, '');
  if (digits.length === 10 && !phone?.trim().startsWith('+')) digits = `91${digits}`;
  return `https://wa.me/${digits}?text=${DEMO_MESSAGE}`;
}
