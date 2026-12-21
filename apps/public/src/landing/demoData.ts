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
  transcript: string;
  medications: DemoMedication[];
}

export interface DockOption {
  id: string;
  label: string;
  monthlyPriceInr: number;
  required?: boolean;
  defaultEnabled?: boolean;
}

export interface PricingTier {
  id: string;
  name: string;
  monthlyPriceInr: number;
  summary: string;
  highlighted?: boolean;
}

export const BASE_MONTHLY_PRICE_INR = 1499;

/** Strictly synthetic OPD scenarios — zero real patient data, zero network/AI calls. */
export const DEMO_SCENARIOS: readonly DemoScenario[] = [
  {
    id: 'fever-cough',
    label: 'Fever & Cough',
    patientLabel: 'Ramesh Verma · 48M',
    transcript:
      '“Ramesh ji ko 3 din se bukhar aur khansi hai. Dolo 650 subah-dopahar-raat 5 din, aur Azee 500 roz ek baar 3 din khane ke baad.”',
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
    transcript:
      '“Meena ji ko khane ke baad jalan aur acidity hai. Pan 40 subah khali pet 7 din, aur Digene syrup raat ko sone se pehle 5 din.”',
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
    transcript:
      '“Arjun ko subah chheenk aur naak beh rahi hai. Montair LC raat ko ek goli 5 din, aur Otrivin nasal drops zaroorat par 3 din.”',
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

export const DOCK_OPTIONS: readonly DockOption[] = [
  {
    id: 'ai-scribe',
    label: 'AI Scribe (Core)',
    monthlyPriceInr: BASE_MONTHLY_PRICE_INR,
    required: true,
    defaultEnabled: true,
  },
  {
    id: 'reception-queue',
    label: 'Reception Queue',
    monthlyPriceInr: 1000,
    defaultEnabled: true,
  },
  {
    id: 'mini-pharmacy',
    label: 'Mini Pharmacy',
    monthlyPriceInr: 600,
    defaultEnabled: false,
  },
  {
    id: 'lab-lite',
    label: 'Lab Lite',
    monthlyPriceInr: 500,
    defaultEnabled: false,
  },
] as const;

export const PRICING_TIERS: readonly PricingTier[] = [
  {
    id: 'starter',
    name: 'Starter',
    monthlyPriceInr: 1499,
    summary: 'Solo Doctor · 300 AI consults · WhatsApp Rx',
  },
  {
    id: 'growth',
    name: 'Growth',
    monthlyPriceInr: 2499,
    summary: 'Up to 3 Doctors · Reception Queue · 600 AI consults',
    highlighted: true,
  },
  {
    id: 'pro',
    name: 'Pro',
    monthlyPriceInr: 4999,
    summary: 'Multi-Doctor Polyclinic · Pharmacy + Lab + TV Board',
  },
] as const;

export function calculateMonthlyTotal(selectedDockIds: readonly string[]): number {
  const selectedSet = new Set(selectedDockIds);
  let total = BASE_MONTHLY_PRICE_INR;
  for (const dock of DOCK_OPTIONS) {
    if (!dock.required && selectedSet.has(dock.id)) {
      total += dock.monthlyPriceInr;
    }
  }
  return total;
}

export function formatInr(amount: number): string {
  return `₹${amount.toLocaleString('en-IN')}`;
}

export function buildWhatsAppDemoHref(selectedDockIds: readonly string[]): string {
  const selectedLabels = DOCK_OPTIONS.filter(
    (dock) => dock.required || selectedDockIds.includes(dock.id),
  ).map((dock) => dock.label);
  const total = formatInr(calculateMonthlyTotal(selectedDockIds));
  const message = `Hi Clinic OS team, I'd like a 10-minute WhatsApp demo. Interested in: ${selectedLabels.join(', ')} (${total}/mo).`;
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}
