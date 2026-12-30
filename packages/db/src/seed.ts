import type { Sql } from 'postgres';

/*
 * SYNTHETIC seed data only (AGENTS.md: no real patients, phones or doctors). Names are obviously
 * fake, phones use the +91 90000 00xxx test range, registration numbers are "TEST-". Idempotent:
 * fixed ids + ON CONFLICT DO NOTHING. Run as the migration owner after `migrate`: seedControl on
 * the control plane, seedPatient on the shared patient DB (D-024).
 */

/** Dock catalogue from docs/MASTER-PLAN.md §6. */
export const DOCK_CATALOG: readonly {
  id: string;
  name: string;
  tier: 'mvp' | 'v1' | 'v2' | 'shell';
}[] = [
  { id: 'reception-queue', name: 'Reception queue', tier: 'mvp' },
  { id: 'ambient-scribe', name: 'Ambient scribe', tier: 'mvp' },
  { id: 'quick-dictate', name: 'Quick dictate', tier: 'mvp' },
  { id: 'templates-formulary', name: 'Templates and formulary', tier: 'mvp' },
  { id: 'vitals-panel', name: 'Vitals panel', tier: 'mvp' },
  { id: 'safety-checks', name: 'Safety checks', tier: 'mvp' },
  { id: 'bilingual-rx', name: 'Bilingual Rx', tier: 'mvp' },
  { id: 'whatsapp-delivery', name: 'WhatsApp delivery', tier: 'mvp' },
  { id: 'fee-tally', name: 'Fee tally', tier: 'mvp' },
  { id: 'tv-board', name: 'TV board', tier: 'v1' },
  { id: 'qr-checkin', name: 'QR check-in', tier: 'v1' },
  { id: 'appointments', name: 'Appointments', tier: 'v1' },
  { id: 'billing', name: 'Billing', tier: 'v1' },
  { id: 'followup-reminders', name: 'Follow-up reminders', tier: 'v1' },
  { id: 'paper-rx-scan', name: 'Paper Rx scan', tier: 'shell' },
  { id: 'mini-pharmacy', name: 'Mini pharmacy', tier: 'shell' },
  { id: 'lab-lite', name: 'Lab lite', tier: 'v2' },
  { id: 'analytics', name: 'Analytics', tier: 'shell' },
  { id: 'multi-location', name: 'Multiple clinics', tier: 'v1' },
  { id: 'multi-doctor', name: 'Multiple doctors', tier: 'v1' },
  { id: 'abdm', name: 'ABDM', tier: 'shell' },
  { id: 'patient-portal', name: 'Patient portal', tier: 'shell' },
  { id: 'teleconsult', name: 'Teleconsult', tier: 'shell' },
  { id: 'specialty-packs', name: 'Specialty packs', tier: 'shell' },
];

export const SEED_IDS = {
  planMvp: '00000000-0000-4000-8000-000000000001',
  clinicA: '00000000-0000-4000-8000-0000000000a1',
  clinicB: '00000000-0000-4000-8000-0000000000b1',
  superAdmin: '00000000-0000-4000-8000-000000000100',
  ownerA: '00000000-0000-4000-8000-0000000001a1',
  doctorA: '00000000-0000-4000-8000-0000000001a2',
  receptionA: '00000000-0000-4000-8000-0000000001a3',
  ownerB: '00000000-0000-4000-8000-0000000001b1',
  doctorB: '00000000-0000-4000-8000-0000000001b2',
} as const;

const testDoctorProfile = (n: number) => ({
  registration_number: `TEST-${String(n).padStart(5, '0')}`,
  council: 'Test Medical Council',
  qualifications: ['MBBS'],
  specialty: 'General Medicine',
  signature_url: null,
});

/** Control plane: dock catalogue, plan, two clinics, users, memberships, subscriptions. */
export async function seedControl(sql: Sql): Promise<void> {
  const I = SEED_IDS;
  await sql.begin(async (tx) => {
    for (const d of DOCK_CATALOG) {
      await tx`
        INSERT INTO docks (id, name, tier, description)
        VALUES (${d.id}, ${d.name}, ${d.tier}, ${`${d.name} dock`})
        ON CONFLICT (id) DO NOTHING`;
    }
    await tx`
      INSERT INTO plans (id, key, name, monthly_price_paise)
      VALUES (${I.planMvp}, 'mvp_pilot', 'MVP pilot (synthetic)', 0)
      ON CONFLICT (id) DO NOTHING`;
    for (const d of DOCK_CATALOG.filter((x) => x.tier === 'mvp' || x.id.startsWith('multi-'))) {
      await tx`
        INSERT INTO plan_docks (plan_id, dock_id) VALUES (${I.planMvp}, ${d.id})
        ON CONFLICT DO NOTHING`;
    }

    const clinics = [
      {
        id: I.clinicA,
        name: 'Test Clinic Alpha',
        slug: 'test-clinic-alpha',
        region: 'ap-mumbai-1',
      },
      {
        id: I.clinicB,
        name: 'Test Clinic Beta',
        slug: 'test-clinic-beta',
        region: 'ap-hyderabad-1',
      },
    ];
    for (const c of clinics) {
      await tx`
        INSERT INTO clinics (id, name, slug, city, state, data_region)
        VALUES (${c.id}, ${c.name}, ${c.slug}, 'Testpur', 'Test State', ${c.region})
        ON CONFLICT (id) DO NOTHING`;
      await tx`
        INSERT INTO clinic_subscriptions (clinic_id, plan_id, status)
        SELECT ${c.id}, ${I.planMvp}, 'active'
        WHERE NOT EXISTS (SELECT 1 FROM clinic_subscriptions WHERE clinic_id = ${c.id})`;
    }

    const users = [
      { id: I.superAdmin, email: 'superadmin@example.test', name: 'Test Super Admin', admin: true },
      { id: I.ownerA, email: 'owner.a@example.test', name: 'Test Owner A', admin: false },
      { id: I.doctorA, email: 'doctor.a@example.test', name: 'Test Doctor A', admin: false },
      {
        id: I.receptionA,
        email: 'reception.a@example.test',
        name: 'Test Reception A',
        admin: false,
      },
      { id: I.ownerB, email: 'owner.b@example.test', name: 'Test Owner B', admin: false },
      { id: I.doctorB, email: 'doctor.b@example.test', name: 'Test Doctor B', admin: false },
    ];
    for (const u of users) {
      await tx`
        INSERT INTO users (id, email, full_name, is_super_admin, email_verified)
        VALUES (${u.id}, ${u.email}, ${u.name}, ${u.admin}, true)
        ON CONFLICT (id) DO NOTHING`;
    }

    const memberships = [
      { clinic: I.clinicA, user: I.ownerA, role: 'owner', profile: null },
      { clinic: I.clinicA, user: I.doctorA, role: 'doctor', profile: testDoctorProfile(1) },
      { clinic: I.clinicA, user: I.receptionA, role: 'receptionist', profile: null },
      { clinic: I.clinicB, user: I.ownerB, role: 'owner', profile: null },
      { clinic: I.clinicB, user: I.doctorB, role: 'doctor', profile: testDoctorProfile(2) },
    ];
    for (const m of memberships) {
      await tx`
        INSERT INTO clinic_memberships (clinic_id, user_id, role, doctor_profile)
        VALUES (${m.clinic}, ${m.user}, ${m.role}, ${m.profile === null ? null : tx.json(m.profile)})
        ON CONFLICT (clinic_id, user_id) DO NOTHING`;
    }
  });
}

/**
 * Patient DB: three synthetic patients per seed clinic. The clinics must already be registered
 * there (a mirror refresh, see `cli.ts seed`), because patients.clinic_id references clinic_mirror.
 */
export async function seedPatient(sql: Sql): Promise<void> {
  const I = SEED_IDS;
  await sql.begin(async (tx) => {
    let n = 0;
    for (const clinic of [I.clinicA, I.clinicB]) {
      for (let i = 1; i <= 3; i += 1) {
        n += 1;
        await tx`
          INSERT INTO patients (clinic_id, phone, full_name, age_years, sex, allergies)
          SELECT ${clinic}, ${`+9190000${String(n).padStart(5, '0')}`}, ${`Test Patient ${n}`},
                 ${20 + n}, ${n % 2 === 0 ? 'female' : 'male'}, ${tx.json([])}
          WHERE NOT EXISTS (
            SELECT 1 FROM patients WHERE clinic_id = ${clinic} AND full_name = ${`Test Patient ${n}`}
          )`;
      }
    }
  });
}
