import {
  clinicTx,
  defineDockApi,
  requireRole,
  sql,
  type DockSubscriptions,
} from '@clinic-os/dock-sdk/server';
import { manifest, settings } from '../manifest';
import { formatQueueToken, maskPhoneLast4 } from './schemas';

interface SubmissionRow {
  [key: string]: unknown;
  id: string;
  encounter_id: string;
  patient_id: string;
  patient_name: string;
  phone: string;
  symptom_chip: string | null;
  consent_whatsapp: boolean;
  consent_ambient: boolean;
  language: 'en' | 'hi';
  token_number: number;
  checked_in_at: string;
}

const STAFF_ROLES = ['owner', 'doctor', 'receptionist', 'nurse'] as const;

export const api = defineDockApi(manifest, (r) => {
  r.get('/', (c) => c.json({ dock: manifest.id, ok: true }));

  r.get('/qr-info', requireRole(...STAFF_ROLES), (c) => {
    const ctx = c.get('clinic');
    if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
    const parsedSettings = settings.parse({});
    return c.json({
      ok: true,
      dock: manifest.id,
      clinicId: ctx.clinicId,
      checkinPathTemplate: '/p/checkin/<clinic-slug>',
      settings: parsedSettings,
    });
  });

  r.get('/submissions', requireRole(...STAFF_ROLES), async (c) => {
    const ctx = c.get('clinic');
    if (!ctx) return c.json({ error: 'unauthenticated' }, 401);
    const parsedSettings = settings.parse({});

    const rows = await clinicTx(c, (tx) =>
      tx.execute<SubmissionRow>(sql`
        SELECT s.id,
               s.encounter_id,
               s.patient_id,
               p.full_name AS patient_name,
               s.phone,
               s.symptom_chip,
               s.consent_whatsapp,
               s.consent_ambient,
               s.language,
               s.token_number,
               s.checked_in_at::text AS checked_in_at
          FROM dk_qr_checkin_submissions s
          JOIN patients p ON p.clinic_id = s.clinic_id AND p.id = s.patient_id
         ORDER BY s.checked_in_at DESC
         LIMIT 50
      `),
    );

    return c.json({
      ok: true,
      submissions: rows.map((row) => ({
        id: row.id,
        encounterId: row.encounter_id,
        patientId: row.patient_id,
        patientName: row.patient_name,
        maskedPhone: maskPhoneLast4(row.phone),
        symptomChip: row.symptom_chip,
        consentWhatsapp: row.consent_whatsapp,
        consentAmbient: row.consent_ambient,
        language: row.language,
        tokenNumber: row.token_number,
        tokenLabel: formatQueueToken(parsedSettings.token_prefix, row.token_number),
        checkedInAt: row.checked_in_at,
      })),
    });
  });
});

// Port 1: events this dock consumes (each must be listed in manifest.events.consumes).
export const subscriptions: DockSubscriptions = {};
