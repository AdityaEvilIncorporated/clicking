import type { Allergy, Vitals } from '@clinic-os/schemas';
import type { FeeStatus, PatientMatchDto, ReceptionStateDto } from './types';

const BASE = '/api/d/reception-queue';

async function readJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok) {
    throw new Error(data?.error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export async function fetchReceptionState(): Promise<ReceptionStateDto> {
  const res = await fetch(`${BASE}/state`, { credentials: 'include' });
  return readJson<ReceptionStateDto>(res);
}

export async function searchPatients(query: string): Promise<PatientMatchDto[]> {
  const res = await fetch(`${BASE}/patients/search?q=${encodeURIComponent(query)}`, {
    credentials: 'include',
  });
  const data = await readJson<{ patients: PatientMatchDto[] }>(res);
  return data.patients;
}

export interface CheckInRequest {
  patient_id?: string;
  new_patient?: {
    phone: string;
    full_name: string;
    age_years: number | null;
    sex: 'male' | 'female' | 'other' | null;
    allergies?: Allergy[];
  };
  doctor_id?: string | null;
  vitals?: Vitals;
  allergies?: Allergy[];
  fee_status: FeeStatus;
  fee_amount_paise: number;
  consent: {
    ambient_recording: boolean;
    whatsapp_rx: boolean;
    language: 'en' | 'hi';
    notice_version: string;
  };
}

export async function checkInPatient(payload: CheckInRequest): Promise<{
  encounter_id: string;
  patient_id: string;
  token_number: number;
}> {
  const res = await fetch(`${BASE}/check-in`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return readJson(res);
}

export async function reorderQueue(orderedEncounterIds: string[]): Promise<void> {
  const res = await fetch(`${BASE}/queue/reorder`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ordered_encounter_ids: orderedEncounterIds }),
  });
  await readJson(res);
}

export async function callNextEncounter(encounterId: string, doctorId?: string): Promise<void> {
  const res = await fetch(`${BASE}/queue/${encodeURIComponent(encounterId)}/call-next`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(doctorId ? { doctor_id: doctorId } : {}),
  });
  await readJson(res);
}

export async function skipEncounter(encounterId: string): Promise<void> {
  const res = await fetch(`${BASE}/queue/${encodeURIComponent(encounterId)}/skip`, {
    method: 'POST',
    credentials: 'include',
  });
  await readJson(res);
}

export async function cancelEncounter(encounterId: string): Promise<void> {
  const res = await fetch(`${BASE}/queue/${encodeURIComponent(encounterId)}/cancel`, {
    method: 'POST',
    credentials: 'include',
  });
  await readJson(res);
}

export async function updateEncounterFee(
  encounterId: string,
  feeStatus: FeeStatus,
  feeAmountPaise?: number,
): Promise<void> {
  const res = await fetch(`${BASE}/queue/${encodeURIComponent(encounterId)}/fee`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      fee_status: feeStatus,
      ...(feeAmountPaise !== undefined ? { fee_amount_paise: feeAmountPaise } : {}),
    }),
  });
  await readJson(res);
}

export async function markPrescriptionPrinted(prescriptionId: string): Promise<void> {
  const res = await fetch(`${BASE}/print-tray/${encodeURIComponent(prescriptionId)}/printed`, {
    method: 'POST',
    credentials: 'include',
  });
  await readJson(res);
}

export async function sendPrescriptionWhatsApp(
  prescriptionId: string,
): Promise<{ wa_me_url: string }> {
  const res = await fetch(`${BASE}/print-tray/${encodeURIComponent(prescriptionId)}/whatsapp`, {
    method: 'POST',
    credentials: 'include',
  });
  return readJson(res);
}

export function subscribeQueueStream(onUpdate: () => void): () => void {
  if (typeof EventSource === 'undefined') return () => undefined;
  const source = new EventSource(`${BASE}/stream`, { withCredentials: true });
  const handle = () => onUpdate();
  source.addEventListener('queue.updated', handle);
  source.addEventListener('print_tray.updated', handle);
  return () => {
    source.removeEventListener('queue.updated', handle);
    source.removeEventListener('print_tray.updated', handle);
    source.close();
  };
}
