import type { Vitals } from '@clinic-os/schemas';
import type { RecordVitalsInput, VitalsEntryRecord, VitalsSparklines } from '../api/schemas';

const BASE = '/api/d/vitals-panel';

export interface PatientVitalsResponse {
  ok: true;
  patient_id: string;
  patient_weight_kg: number | null;
  age_years: number | null;
  entries: VitalsEntryRecord[];
  latest: VitalsEntryRecord | null;
  sparklines: VitalsSparklines;
}

export interface EncounterVitalsResponse {
  ok: true;
  encounter_id: string;
  patient_id: string;
  patient_weight_kg: number | null;
  age_years: number | null;
  /** What the doctor sees for this visit, whoever entered it. */
  encounter_vitals: Vitals;
  entries: VitalsEntryRecord[];
  latest: VitalsEntryRecord | null;
  sparklines: VitalsSparklines;
}

export interface RecordVitalsResponse {
  ok: true;
  entry: VitalsEntryRecord;
  synced_patient_weight: boolean;
  synced_encounter_vitals: boolean;
}

export interface ClinicPatientOption {
  id: string;
  full_name: string;
  age_years: number | null;
  sex: string | null;
  weight_kg: number | null;
}

export class VitalsApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(code);
    this.name = 'VitalsApiError';
  }
}

async function requestJson<T>(
  url: string,
  init?: RequestInit,
  fetcher: typeof fetch = fetch,
): Promise<T> {
  const res = await fetcher(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => null)) as ({ error?: string } & T) | null;
  if (!res.ok || !data) {
    throw new VitalsApiError(res.status, data?.error ?? `http_${res.status}`);
  }
  return data;
}

export async function fetchPatientVitals(
  patientId: string,
  fetcher?: typeof fetch,
): Promise<PatientVitalsResponse> {
  return requestJson<PatientVitalsResponse>(
    `${BASE}/patients/${encodeURIComponent(patientId)}/entries`,
    undefined,
    fetcher,
  );
}

export async function fetchEncounterVitals(
  encounterId: string,
  fetcher?: typeof fetch,
): Promise<EncounterVitalsResponse> {
  return requestJson<EncounterVitalsResponse>(
    `${BASE}/encounters/${encodeURIComponent(encounterId)}/summary`,
    undefined,
    fetcher,
  );
}

export async function recordVitalsEntry(
  input: RecordVitalsInput,
  fetcher?: typeof fetch,
): Promise<RecordVitalsResponse> {
  return requestJson<RecordVitalsResponse>(
    `${BASE}/entries`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
    fetcher,
  );
}

export async function fetchRecentVitals(fetcher?: typeof fetch): Promise<VitalsEntryRecord[]> {
  const data = await requestJson<{ ok: true; entries: VitalsEntryRecord[] }>(
    `${BASE}/recent`,
    undefined,
    fetcher,
  );
  return data.entries;
}

export async function fetchClinicPatients(fetcher?: typeof fetch): Promise<ClinicPatientOption[]> {
  const data = await requestJson<{ ok: true; patients: ClinicPatientOption[] }>(
    '/api/patients',
    undefined,
    fetcher,
  );
  return data.patients;
}
