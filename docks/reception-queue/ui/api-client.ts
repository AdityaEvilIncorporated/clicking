import type { Allergy, Vitals } from '@clinic-os/schemas';
import type { CheckInPayment, FeeStatus, PatientMatchDto, ReceptionStateDto } from './types';

const BASE = '/api/d/reception-queue';

async function readJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok) {
    if (data?.error === 'unknown_doctor') {
      throw new Error('That doctor no longer works here. Refresh the page and choose again.');
    }
    throw new Error(data?.error ?? 'Soma did not answer. Try again in a minute.');
  }
  return data as T;
}

export async function fetchReceptionState(): Promise<ReceptionStateDto> {
  const res = await fetch(`${BASE}/state`, { credentials: 'include' });
  return readJson<ReceptionStateDto>(res);
}

export async function searchPatients(query: string): Promise<PatientMatchDto[]> {
  // The typed name or phone travels in the body: addresses end up in logs and history.
  const res = await fetch(`${BASE}/patients/search`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: query }),
  });
  const data = await readJson<{ patients: PatientMatchDto[] }>(res);
  return data.patients;
}

export interface CheckInRequest {
  /** One per filled form, kept when it is sent again: one visit and one payment. */
  request_id: string;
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
  /** A returning patient's whole list, only when it was changed. */
  allergies?: Allergy[];
  /** The names the form showed. The server removes none but these. */
  allergies_shown?: string[];
  fee_status: CheckInPayment;
  fee_amount_paise: number;
  /** What came in, up to the fee. The rest stays due. Only with `split`. */
  fee_split?: { cash_paise: number; upi_paise: number };
  consent: {
    /** null: not answered now, so what the patient said before stands. */
    ambient_recording: boolean | null;
    whatsapp_rx: boolean | null;
    language: 'en' | 'hi';
    notice_version: string;
  };
}

export interface FeeReply {
  /** What is really saved, not always what was chosen. null: paid by card or by several methods. */
  fee_status?: FeeStatus | null;
  /** What the patient still owes. */
  fee_due_paise?: number;
  /** false: the money dock refused the payment. The check-in stays. null: there was none. */
  payment_saved?: boolean | null;
  payment_error?: string | null;
}

export interface CheckInReply extends FeeReply {
  encounter_id: string;
  patient_id: string;
  token_number: number;
}

export async function checkInPatient(payload: CheckInRequest): Promise<CheckInReply> {
  const res = await fetch(`${BASE}/check-in`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return readJson(res);
}

export interface TakePaymentRequest {
  fee_status: CheckInPayment;
  /** Left out for a fee already on record. */
  fee_amount_paise?: number;
  /** What this screen shows as owed, so that a repeated part payment is refused. */
  owed_paise: number;
  fee_split?: { cash_paise: number; upi_paise: number };
}

export async function takePayment(
  encounterId: string,
  request: TakePaymentRequest,
): Promise<FeeReply> {
  const res = await fetch(`${BASE}/queue/${encodeURIComponent(encounterId)}/fee`, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (res.status === 409) {
    throw new Error('The amount due has changed since you opened this. Check it and save again.');
  }
  if (res.status === 404) throw new Error('This token was skipped or cancelled.');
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

export async function markPrescriptionPrinted(prescriptionId: string): Promise<void> {
  const res = await fetch(`${BASE}/print-tray/${encodeURIComponent(prescriptionId)}/printed`, {
    method: 'POST',
    credentials: 'include',
  });
  await readJson(res);
}

/** The PDF stored when the doctor approved. Rejects with a sentence when there is none. */
export async function fetchRxPdf(prescriptionId: string): Promise<Blob> {
  const res = await fetch(`/api/rx/${encodeURIComponent(prescriptionId)}/pdf`, {
    credentials: 'include',
  });
  if (res.status === 404) {
    throw new Error(
      'Nothing was printed: this prescription has no saved PDF yet, and the doctor can save it in the consultation.',
    );
  }
  if (!res.ok || !(res.headers.get('content-type') ?? '').includes('application/pdf')) {
    throw new Error('Nothing was printed: the PDF did not load.');
  }
  return res.blob();
}

/** Makes the patient's link to the stored PDF. The server chooses the address. */
export async function createRxLink(prescriptionId: string): Promise<{ whatsappUrl: string }> {
  const res = await fetch(`/api/rx/${encodeURIComponent(prescriptionId)}/share`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ language: 'en' }),
  });
  return readJson(res);
}

/** Notes that the WhatsApp message was opened for this prescription. */
export async function sendPrescriptionWhatsApp(prescriptionId: string): Promise<void> {
  const res = await fetch(`${BASE}/print-tray/${encodeURIComponent(prescriptionId)}/whatsapp`, {
    method: 'POST',
    credentials: 'include',
  });
  await readJson(res);
}

export function subscribeQueueStream(onUpdate: () => void): () => void {
  if (typeof EventSource === 'undefined') return () => undefined;
  const source = new EventSource(`${BASE}/stream`, { withCredentials: true });
  const handle = () => onUpdate();
  // rx.approved: the doctor signed a prescription, so the print list has a new row.
  const events = ['queue.updated', 'print_tray.updated', 'rx.approved', 'realtime.resync'];
  for (const name of events) source.addEventListener(name, handle);
  return () => {
    for (const name of events) source.removeEventListener(name, handle);
    source.close();
  };
}
