import { describe, expect, it } from 'vitest';
import {
  ClinicSchema,
  ConsentSchema,
  DoctorProfileSchema,
  EncounterSchema,
  MembershipSchema,
  PatientSchema,
  UserSchema,
  VitalsSchema,
  schemasVersion,
} from '../index';
import { CLINIC_A, DOCTOR_USER, ENCOUNTER_1, NOW, PATIENT_1, id, omit } from './fixtures';

const ok = (s: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) =>
  expect(s.safeParse(v).success).toBe(true);
const bad = (s: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) =>
  expect(s.safeParse(v).success).toBe(false);

describe('exports', () => {
  it('exposes a contract version', () => {
    expect(schemasVersion).toBe('1.0.0');
  });
});

describe('ClinicSchema', () => {
  const clinic = {
    id: CLINIC_A,
    name: 'Test Clinic A',
    slug: 'test-clinic-a',
    city: 'Testpur',
    state: null,
    timezone: 'Asia/Kolkata',
    data_region: 'ap-mumbai-1',
    created_at: NOW,
  };
  it('accepts a Mumbai-region clinic', () => ok(ClinicSchema, clinic));
  it('accepts a Hyderabad-region clinic', () =>
    ok(ClinicSchema, { ...clinic, data_region: 'ap-hyderabad-1' }));
  it('rejects the old AWS region, a non-India region and an empty region', () => {
    bad(ClinicSchema, { ...clinic, data_region: 'ap-south-1' });
    bad(ClinicSchema, { ...clinic, data_region: 'us-east-1' });
    bad(ClinicSchema, { ...clinic, data_region: '' });
  });
  it('rejects a missing data region', () => bad(ClinicSchema, omit(clinic, 'data_region')));
  it('rejects a bad slug, id or timestamp', () => {
    bad(ClinicSchema, { ...clinic, slug: 'Test Clinic' });
    bad(ClinicSchema, { ...clinic, id: 'clinic-1' });
    bad(ClinicSchema, { ...clinic, created_at: '20/12/2026' });
  });
});

describe('UserSchema', () => {
  const user = {
    id: DOCTOR_USER,
    email: 'doctor.a@example.test',
    full_name: 'Test Doctor A',
    is_super_admin: false,
    created_at: NOW,
  };
  it('accepts a user', () => ok(UserSchema, user));
  it('rejects a bad email or empty name', () => {
    bad(UserSchema, { ...user, email: 'not-an-email' });
    bad(UserSchema, { ...user, full_name: ' ' });
  });
});

describe('MembershipSchema and DoctorProfileSchema', () => {
  const profile = {
    registration_number: 'TEST-REG-0001',
    council: 'Test Medical Council',
    qualifications: ['MBBS'],
    specialty: null,
    signature_url: null,
  };
  const doctor = {
    id: id(10),
    clinic_id: CLINIC_A,
    user_id: DOCTOR_USER,
    role: 'doctor',
    doctor_profile: profile,
    active: true,
    created_at: NOW,
  };

  it('accepts a doctor with a profile and a receptionist or lab technician without one', () => {
    ok(MembershipSchema, doctor);
    ok(MembershipSchema, { ...doctor, role: 'receptionist', doctor_profile: null });
    ok(MembershipSchema, { ...doctor, role: 'lab', doctor_profile: null });
  });
  it('rejects a doctor without a profile, or a non-doctor with one', () => {
    bad(MembershipSchema, { ...doctor, doctor_profile: null });
    bad(MembershipSchema, { ...doctor, role: 'nurse' });
    bad(MembershipSchema, { ...doctor, role: 'lab' });
  });
  it('rejects an unknown role', () => bad(MembershipSchema, { ...doctor, role: 'admin' }));
  it('profile needs reg no, council and a qualification', () => {
    ok(DoctorProfileSchema, profile);
    bad(DoctorProfileSchema, { ...profile, registration_number: '' });
    bad(DoctorProfileSchema, { ...profile, qualifications: [] });
    bad(DoctorProfileSchema, { ...profile, signature_url: 'not a url' });
  });
});

describe('PatientSchema', () => {
  const patient = {
    id: PATIENT_1,
    clinic_id: CLINIC_A,
    phone: '+910000000001',
    full_name: 'Test Patient One',
    age_years: 48,
    sex: 'male',
    weight_kg: 72,
    abha_number: '00-0000-0000-0001',
    allergies: [{ substance: 'Penicillin', reaction: 'rash', severity: 'moderate' }],
    created_at: NOW,
  };
  it('accepts a patient with allergies', () => ok(PatientSchema, patient));
  it('allows two family members on the same phone', () => {
    ok(PatientSchema, patient);
    ok(PatientSchema, {
      ...patient,
      id: id(30),
      full_name: 'Test Patient Two',
      sex: 'female',
      allergies: [],
    });
  });
  it('accepts unknown demographics as null', () =>
    ok(PatientSchema, {
      ...patient,
      age_years: null,
      sex: null,
      weight_kg: null,
      abha_number: null,
    }));
  it('rejects bad phone, age, ABHA and allergy entries', () => {
    bad(PatientSchema, { ...patient, phone: '0000000001' });
    bad(PatientSchema, { ...patient, age_years: -1 });
    bad(PatientSchema, { ...patient, age_years: 4.5 });
    bad(PatientSchema, { ...patient, abha_number: '1234' });
    bad(PatientSchema, {
      ...patient,
      allergies: [{ substance: '', reaction: null, severity: null }],
    });
    bad(PatientSchema, {
      ...patient,
      allergies: [{ substance: 'Sulfa', reaction: null, severity: 'fatal' }],
    });
  });
  it('rejects a patient with no clinic', () => {
    bad(PatientSchema, omit(patient, 'clinic_id'));
  });
});

describe('ConsentSchema', () => {
  const consent = {
    id: id(40),
    clinic_id: CLINIC_A,
    patient_id: PATIENT_1,
    purpose: 'ambient_recording',
    granted: true,
    notice_version: '2026-12-v1',
    language: 'hi',
    recorded_by: DOCTOR_USER,
    recorded_at: NOW,
  };
  it('accepts a grant and a withdrawal', () => {
    ok(ConsentSchema, consent);
    ok(ConsentSchema, { ...consent, granted: false });
  });
  it('rejects an unknown purpose, language or missing notice version', () => {
    bad(ConsentSchema, { ...consent, purpose: 'marketing' });
    bad(ConsentSchema, { ...consent, language: 'fr' });
    bad(ConsentSchema, { ...consent, notice_version: '' });
  });
});

describe('VitalsSchema and EncounterSchema', () => {
  const vitals = {
    bp_systolic: 140,
    bp_diastolic: 90,
    pulse_bpm: 80,
    temperature_f: 100.2,
    spo2_pct: 98,
    weight_kg: 72,
  };
  const encounter = {
    id: ENCOUNTER_1,
    clinic_id: CLINIC_A,
    patient_id: PATIENT_1,
    doctor_id: DOCTOR_USER,
    token_number: 14,
    status: 'waiting',
    queue_position: 2,
    vitals,
    created_at: NOW,
  };
  it('accepts partial and empty vitals', () => {
    ok(VitalsSchema, vitals);
    ok(VitalsSchema, {});
    ok(VitalsSchema, { temperature_f: null });
  });
  it('rejects impossible vitals', () => {
    bad(VitalsSchema, { ...vitals, bp_diastolic: 150 });
    bad(VitalsSchema, { bp_systolic: 120 });
    bad(VitalsSchema, { spo2_pct: 101 });
    bad(VitalsSchema, { temperature_f: 40 });
    bad(VitalsSchema, { glucose: 100 });
  });
  it('accepts a waiting encounter and a completed one', () => {
    ok(EncounterSchema, encounter);
    ok(EncounterSchema, { ...encounter, status: 'completed', queue_position: null });
    ok(EncounterSchema, { ...encounter, doctor_id: null });
  });
  it('rejects bad status, token, queue position or missing doctor', () => {
    bad(EncounterSchema, { ...encounter, status: 'done' });
    bad(EncounterSchema, { ...encounter, token_number: 0 });
    bad(EncounterSchema, { ...encounter, status: 'completed' });
    bad(EncounterSchema, {
      ...encounter,
      status: 'in_consult',
      queue_position: null,
      doctor_id: null,
    });
  });
});
