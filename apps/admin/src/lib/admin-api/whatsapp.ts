// Each clinic's automatic WhatsApp messages (T-053, T-124). Super Admin only.
import { requestJson } from './client';

export interface AdminClinicWhatsApp {
  enabled: boolean;
  monthly_limit: number;
}

const ofClinic = (clinicId: string) =>
  `/api/admin/clinics/${encodeURIComponent(clinicId)}/whatsapp`;

export function getClinicWhatsApp(
  clinicId: string,
): Promise<{ ok: true; whatsapp: AdminClinicWhatsApp }> {
  return requestJson(ofClinic(clinicId), { method: 'GET' });
}

export function saveClinicWhatsApp(
  clinicId: string,
  whatsapp: AdminClinicWhatsApp,
): Promise<{ ok: true; whatsapp: AdminClinicWhatsApp }> {
  return requestJson(ofClinic(clinicId), { method: 'PUT', body: JSON.stringify(whatsapp) });
}
