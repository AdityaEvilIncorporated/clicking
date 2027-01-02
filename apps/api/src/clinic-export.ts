// What the owner's download of the whole clinic holds (T-145): one sheet per kind of record, in
// plain words. A new kind of record that belongs to the clinic is added here, and its table gets
// app.let_owner_download() if it is a dock's (patient 0034).
import {
  CHECK_NAMES,
  readChecksOff,
  readVitals,
  type Duration,
  type RxDraft,
} from '@clinic-os/schemas';
import { sql, type SQL } from 'drizzle-orm';

/** What DELETE /api/patients/:id puts in place of an erased patient's number. */
export const ERASED_PHONE = '+910000000000';

export type Cell = string | number | null;
export type SheetRow = Record<string, Cell>;
type Raw = Record<string, unknown>;

export interface ExportPart {
  id: string;
  /** The sheet's name: at most 31 characters, as Excel allows. */
  title: string;
  /**
   * The clinic's rows. `_at` and `_id` give the order and are not shown. Every other column is one of
   * the sheet, unless `rows` reads it.
   */
  query: (clinicId: string) => SQL;
  /** Columns that hold a user id, to be shown as that person's name. */
  people?: readonly string[];
  /** For saved JSON: the sheet's rows of one database row. */
  rows?: (raw: Raw) => SheetRow[];
}

/** Date and time in India, which sorts as text. */
const at = (column: string) =>
  sql.raw(`to_char(${column} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI')`);
const rupees = (column: string) => sql.raw(`(${column} / 100.0)::float8`);
const yesNo = (column: string) => sql.raw(`CASE WHEN ${column} THEN 'Yes' ELSE 'No' END`);

const PATIENT = sql.raw(`p.full_name AS "Patient", p.phone AS "Phone"`);
/** Every table here has clinic_id, and so have its joins: a row never meets another clinic's. */
const join = (table: string, as: string, id: string, from = 't') =>
  sql.raw(`LEFT JOIN ${table} ${as} ON ${as}.clinic_id = ${from}.clinic_id AND ${as}.id = ${id}`);

/** The patient `p` was erased (DELETE /api/patients/:id). A booking and a PDF still hold the name. */
const ERASED = sql.raw(`(p.phone IS NOT DISTINCT FROM '${ERASED_PHONE}')`);

const list = (v: unknown): Raw[] => (Array.isArray(v) ? (v as Raw[]) : []);
const lines = (v: unknown, key: string): string | null =>
  list(v)
    .map((x) => x[key])
    .filter((x): x is string => typeof x === 'string')
    .join('\n') || null;

export function durationText(d: Duration | null | undefined): string | null {
  if (!d) return null;
  if (d === 'CONTINUE') return 'Continue';
  return `${d.value} ${d.value === 1 ? d.unit.slice(0, -1) : d.unit}`;
}

function followUpText(f: RxDraft['follow_up'] | undefined): string | null {
  const days = f?.after_days ? `After ${f.after_days} ${f.after_days === 1 ? 'day' : 'days'}` : '';
  return [days, f?.condition].filter(Boolean).join(', ') || null;
}

/** Takes the JSON columns out of a row and leaves what goes to the sheet as it is. */
function without(raw: Raw, ...json: string[]): SheetRow {
  return Object.fromEntries(
    Object.entries(raw).filter(([k]) => !json.includes(k) && !k.startsWith('_')),
  ) as SheetRow;
}

/** One line per medicine. A value that nobody gave stays empty. */
function medicineRows(medications: unknown, before: SheetRow, after: SheetRow = {}): SheetRow[] {
  return (list(medications) as Partial<RxDraft['medications'][number]>[]).map((m, i) => ({
    ...before,
    No: i + 1,
    Medicine: m.brand ?? null,
    Salt: m.generic_salt ?? null,
    Dose: m.dose ?? null,
    'How often': m.frequency ?? null,
    'For how long': durationText(m.duration),
    Route: m.route ?? null,
    Instructions: m.instructions ?? null,
    ...after,
  }));
}

export const EXPORT_PARTS: readonly ExportPart[] = [
  {
    id: 'patients',
    title: 'Patients',
    query: (c) => sql`
      SELECT t.created_at AS _at, t.id AS _id, t.full_name AS "Name", t.phone AS "Phone",
             t.age_years AS "Age", t.sex AS "Sex", t.weight_kg::float8 AS "Weight (kg)",
             t.abha_number AS "ABHA number", t.allergies, ${at('t.created_at')} AS "Added on",
             t.id AS "Patient ID"
        FROM patients t WHERE t.clinic_id = ${c}::uuid`,
    rows: (raw) => {
      const { 'Added on': added, 'Patient ID': id, ...row } = without(raw, 'allergies');
      const allergies = list(raw.allergies).map((a) =>
        [a.substance, a.reaction, a.severity].filter(Boolean).join(', '),
      );
      return [
        {
          ...row,
          Allergies: allergies.join('\n') || null,
          'Added on': added ?? null,
          'Patient ID': id ?? null,
        },
      ];
    },
  },
  {
    id: 'visits',
    title: 'Visits',
    query: (c) => sql`
      SELECT t.created_at AS _at, t.id AS _id, ${at('t.created_at')} AS "Date", ${PATIENT},
             t.token_number AS "Token", t.doctor_id AS "Doctor", t.status AS "Status", t.vitals,
             t.id AS "Visit ID", t.patient_id AS "Patient ID"
        FROM encounters t ${join('patients', 'p', 't.patient_id')} WHERE t.clinic_id = ${c}::uuid`,
    people: ['Doctor'],
    rows: (raw) => {
      const { 'Visit ID': visit, 'Patient ID': patient, ...row } = without(raw, 'vitals');
      const { vitals: v, unread } = readVitals(raw.vitals);
      const bp = v.bp_systolic != null ? `${v.bp_systolic}/${v.bp_diastolic ?? ''}` : null;
      return [
        {
          ...row,
          BP: bp,
          'Temperature (F)': v.temperature_f ?? null,
          Pulse: v.pulse_bpm ?? null,
          'SpO2 (%)': v.spo2_pct ?? null,
          'Weight (kg)': v.weight_kg ?? null,
          'Height (cm)': v.height_cm ?? null,
          'Blood sugar (mg/dl)': v.rbs_mg_dl ?? null,
          'Other vitals': unread.join('\n') || null,
          'Visit ID': visit ?? null,
          'Patient ID': patient ?? null,
        },
      ];
    },
  },
  {
    id: 'prescriptions',
    title: 'Prescriptions',
    query: (c) => sql`
      SELECT t.created_at AS _at, t.id AS _id, ${at('coalesce(t.approved_at, t.created_at)')} AS "Date",
             ${PATIENT}, CASE t.status WHEN 'approved' THEN 'Approved' ELSE 'Draft, not approved' END AS "Status",
             t.version AS "Version", t.approved_by AS "Approved by", t.approver, t.structured_rx,
             t.safety_overrides, t.checks_off, t.id AS "Prescription ID", t.encounter_id AS "Visit ID"
        FROM prescriptions t ${join('encounters', 'e', 't.encounter_id')}
             ${join('patients', 'p', 'e.patient_id', 'e')}
       WHERE t.clinic_id = ${c}::uuid`,
    people: ['Approved by'],
    rows: (raw) => {
      const {
        'Prescription ID': id,
        'Visit ID': visit,
        ...row
      } = without(raw, 'approver', 'structured_rx', 'safety_overrides', 'checks_off');
      const rx = (raw.structured_rx ?? {}) as Partial<RxDraft>;
      const approver = raw.approver as { registration_number?: string } | null;
      const overrides = list(raw.safety_overrides).map((o) =>
        [o.code, o.subject, o.reason].filter(Boolean).join(': '),
      );
      return [
        {
          ...row,
          'Registration number': approver?.registration_number ?? null,
          Complaints: lines(rx.chief_complaints, 'text'),
          Diagnosis: lines(rx.diagnosis, 'text'),
          Tests: lines(rx.investigations, 'name'),
          Advice: lines(rx.advice, 'text'),
          'Follow-up': followUpText(rx.follow_up),
          'Other medicines mentioned': lines(rx.prior_meds_mentioned_not_prescribed, 'name'),
          'Warnings overridden': overrides.join('\n') || null,
          'Checks switched off':
            readChecksOff(raw.checks_off)
              .map((check) => CHECK_NAMES[check])
              .join('\n') || null,
          'Prescription ID': id ?? null,
          'Visit ID': visit ?? null,
        },
      ];
    },
  },
  {
    id: 'medicines',
    title: 'Medicines prescribed',
    query: (c) => sql`
      SELECT t.created_at AS _at, t.id AS _id, ${at('coalesce(t.approved_at, t.created_at)')} AS "Date",
             ${PATIENT}, CASE t.status WHEN 'approved' THEN 'Approved' ELSE 'Draft, not approved' END AS "Status",
             t.structured_rx -> 'medications' AS medications, t.doses_to_confirm
        FROM prescriptions t ${join('encounters', 'e', 't.encounter_id')}
             ${join('patients', 'p', 'e.patient_id', 'e')}
       WHERE t.clinic_id = ${c}::uuid`,
    rows: (raw) => {
      const copied = new Set((raw.doses_to_confirm as number[] | null) ?? []);
      return medicineRows(raw.medications, without(raw, 'medications', 'doses_to_confirm'), {
        'Prescription ID': String(raw._id),
      }).map((row, i) =>
        copied.has(i) ? { ...row, Status: 'Draft, copied dose not confirmed' } : row,
      );
    },
  },
  {
    id: 'consents',
    title: 'Consent answers',
    query: (c) => sql`
      SELECT t.recorded_at AS _at, t.id AS _id, ${at('t.recorded_at')} AS "Date", ${PATIENT},
             t.purpose AS "Asked for", ${yesNo('t.granted')} AS "Agreed", t.language AS "Language",
             t.notice_version AS "Notice", t.recorded_by AS "Recorded by", t.patient_id AS "Patient ID"
        FROM consents t ${join('patients', 'p', 't.patient_id')} WHERE t.clinic_id = ${c}::uuid`,
    people: ['Recorded by'],
  },
  {
    id: 'vitals',
    title: 'Vitals',
    query: (c) => sql`
      SELECT t.recorded_at AS _at, t.id AS _id, ${at('t.recorded_at')} AS "Date", ${PATIENT},
             t.bp_sys AS "BP upper", t.bp_dia AS "BP lower", t.temp_f::float8 AS "Temperature (F)",
             t.pulse AS "Pulse", t.spo2 AS "SpO2 (%)", t.weight_kg::float8 AS "Weight (kg)",
             t.height_cm::float8 AS "Height (cm)", t.recorded_by AS "Recorded by",
             t.encounter_id AS "Visit ID", t.patient_id AS "Patient ID"
        FROM dk_vitals_panel_entries t ${join('patients', 'p', 't.patient_id')}
       WHERE t.clinic_id = ${c}::uuid`,
    people: ['Recorded by'],
  },
  {
    id: 'lab',
    title: 'Lab tests',
    // The newest result of each test, as the app shows it.
    query: (c) => sql`
      SELECT o.ordered_at AS _at, t.id AS _id, o.order_number AS "Order", ${at('o.ordered_at')} AS "Ordered on",
             ${PATIENT}, t.test_name AS "Test", t.sample_type AS "Sample", o.status AS "Status",
             r.value AS "Result", t.unit AS "Unit", t.reference_range AS "Normal range",
             CASE WHEN r.abnormal THEN 'Yes' END AS "Marked abnormal", ${at('o.resulted_at')} AS "Result on",
             ${rupees('t.price_paise')} AS "Price (₹)", o.ordered_by AS "Ordered by",
             o.cancel_reason AS "Cancelled because", o.encounter_id AS "Visit ID", o.patient_id AS "Patient ID"
        FROM dk_lab_lite_order_items t
        JOIN dk_lab_lite_orders o ON o.clinic_id = t.clinic_id AND o.id = t.order_id
        LEFT JOIN dk_lab_lite_results r ON r.clinic_id = t.clinic_id AND r.order_id = t.order_id
             AND r.order_item_id = t.id AND r.version = o.result_version
        ${join('patients', 'p', 'o.patient_id')}
       WHERE t.clinic_id = ${c}::uuid`,
    people: ['Ordered by'],
  },
  {
    id: 'appointments',
    title: 'Appointments',
    query: (c) => sql`
      SELECT t.created_at AS _at, t.id AS _id, t.slot_date::text AS "Date", to_char(t.slot_time, 'HH24:MI') AS "Time",
             CASE WHEN ${ERASED} THEN p.full_name ELSE t.patient_name END AS "Patient",
             CASE WHEN ${ERASED} THEN p.phone ELSE t.patient_phone END AS "Phone", t.doctor_id AS "Doctor",
             t.status AS "Status", CASE WHEN NOT ${ERASED} THEN t.reason END AS "Reason",
             CASE t.source WHEN 'clinic' THEN 'Clinic' ELSE 'Booking page' END AS "Booked through",
             t.encounter_id AS "Visit ID", t.patient_id AS "Patient ID"
        FROM dk_appointments_bookings t ${join('patients', 'p', 't.patient_id')} WHERE t.clinic_id = ${c}::uuid`,
    people: ['Doctor'],
  },
  {
    id: 'followups',
    title: 'Follow-ups',
    query: (c) => sql`
      SELECT t.created_at AS _at, t.id AS _id, t.due_date::text AS "Due on", ${PATIENT}, t.reason AS "Reason",
             t.status AS "Status", ${at('t.returned_at')} AS "Came back on", t.contact_attempts AS "Times contacted",
             t.last_outcome AS "Last answer",
             ${at('t.sent_at')} AS "Reminder sent on", t.sent_by AS "Sent by",
             t.encounter_id AS "Visit ID", t.patient_id AS "Patient ID"
        FROM dk_followup_reminders_items t ${join('patients', 'p', 't.patient_id')}
       WHERE t.clinic_id = ${c}::uuid`,
    people: ['Sent by'],
  },
  {
    id: 'checkins',
    title: 'Check-ins and fees',
    query: (c) => sql`
      SELECT t.checked_in_at AS _at, t.id AS _id, ${at('t.checked_in_at')} AS "Date", ${PATIENT},
             ${rupees('t.fee_amount_paise')} AS "Fee (₹)", t.fee_status AS "Paid by", t.checked_in_by AS "Checked in by",
             t.encounter_id AS "Visit ID", t.patient_id AS "Patient ID"
        FROM dk_reception_queue_checkins t ${join('patients', 'p', 't.patient_id')}
       WHERE t.clinic_id = ${c}::uuid`,
    people: ['Checked in by'],
  },
  {
    id: 'bills',
    title: 'Bills',
    query: (c) => sql`
      SELECT t.issued_at AS _at, t.id AS _id, t.invoice_number AS "Bill number", t.invoice_date::text AS "Date",
             ${PATIENT}, t.status AS "Status", ${rupees('t.subtotal_paise')} AS "Before tax (₹)",
             ${rupees('t.cgst_paise')} AS "CGST (₹)", ${rupees('t.sgst_paise')} AS "SGST (₹)",
             ${rupees('t.total_paise')} AS "Total (₹)", ${rupees('t.paid_paise')} AS "Paid (₹)",
             ${rupees('t.refunded_paise')} AS "Refunded (₹)", t.clinic_gstin AS "Clinic GSTIN", t.note AS "Note",
             t.issued_by AS "Made by", ${at('t.written_off_at')} AS "Written off on",
             t.write_off_reason AS "Written off because", t.encounter_id AS "Visit ID", t.patient_id AS "Patient ID"
        FROM dk_billing_invoices t ${join('patients', 'p', 't.patient_id')} WHERE t.clinic_id = ${c}::uuid`,
    people: ['Made by'],
  },
  {
    id: 'bill-lines',
    title: 'Bill items',
    query: (c) => sql`
      SELECT t.created_at AS _at, t.id AS _id, i.invoice_number AS "Bill number", i.invoice_date::text AS "Date",
             t.description AS "Item", t.category AS "Kind", t.quantity AS "Quantity",
             ${rupees('t.unit_price_paise')} AS "Price (₹)", (t.gst_bps / 100.0)::float8 AS "GST (%)",
             ${rupees('t.line_total_paise')} AS "Total (₹)"
        FROM dk_billing_line_items t ${join('dk_billing_invoices', 'i', 't.invoice_id')}
       WHERE t.clinic_id = ${c}::uuid`,
  },
  {
    id: 'payments',
    title: 'Payments',
    query: (c) => sql`
      SELECT t.received_at AS _at, t.id AS _id, ${at('t.received_at')} AS "Date", i.invoice_number AS "Bill number",
             ${PATIENT}, ${rupees('t.amount_paise')} AS "Amount (₹)", t.method AS "Paid by",
             t.reference AS "Reference", t.received_by AS "Received by"
        FROM dk_billing_payments t ${join('dk_billing_invoices', 'i', 't.invoice_id')}
             ${join('patients', 'p', 'i.patient_id')}
       WHERE t.clinic_id = ${c}::uuid`,
    people: ['Received by'],
  },
  {
    id: 'refunds',
    title: 'Refunds',
    query: (c) => sql`
      SELECT t.refunded_at AS _at, t.id AS _id, ${at('t.refunded_at')} AS "Date", i.invoice_number AS "Bill number",
             ${PATIENT}, ${rupees('t.amount_paise')} AS "Amount (₹)", t.method AS "Paid back by",
             t.reason AS "Reason", t.reference AS "Reference", t.refunded_by AS "Refunded by"
        FROM dk_billing_refunds t ${join('dk_billing_invoices', 'i', 't.invoice_id')}
             ${join('patients', 'p', 'i.patient_id')}
       WHERE t.clinic_id = ${c}::uuid`,
    people: ['Refunded by'],
  },
  {
    id: 'fees',
    title: 'Fees without a bill',
    query: (c) => sql`
      SELECT t.recorded_at AS _at, t.id AS _id, ${at('t.recorded_at')} AS "Date", ${PATIENT},
             ${rupees('t.amount_paise')} AS "Amount (₹)", t.fee_status AS "Paid by", t.upi_reference AS "Reference",
             t.receipt_number AS "Receipt number", t.note AS "Note", t.recorded_by AS "Recorded by",
             t.encounter_id AS "Visit ID", t.patient_id AS "Patient ID"
        FROM dk_fee_tally_entries t ${join('patients', 'p', 't.patient_id')} WHERE t.clinic_id = ${c}::uuid`,
    people: ['Recorded by'],
  },
  {
    id: 'cash-out',
    title: 'Cash paid out',
    query: (c) =>
      sql.join(
        ['dk_billing_cash_outs', 'dk_fee_tally_cash_outs'].map(
          (table) => sql`
      SELECT t.paid_at AS _at, t.id AS _id, ${at('t.paid_at')} AS "Date", ${rupees('t.amount_paise')} AS "Amount (₹)",
             t.purpose AS "For", t.paid_by AS "Paid by", ${at('t.cancelled_at')} AS "Cancelled on",
             t.cancel_reason AS "Cancelled because"
        FROM ${sql.raw(table)} t WHERE t.clinic_id = ${c}::uuid`,
        ),
        sql` UNION ALL `,
      ),
    people: ['Paid by'],
  },
  {
    id: 'day-close',
    title: 'Cash counted each day',
    query: (c) =>
      sql.join(
        [
          { table: 'dk_billing_day_closes', refunded: 't.cash_refunded_paise' },
          { table: 'dk_fee_tally_day_closes', refunded: '0::bigint' },
        ].map(
          ({ table, refunded }) => sql`
      SELECT t.closed_at AS _at, t.id AS _id, t.business_date::text AS "Day",
             ${rupees('t.opening_cash_paise')} AS "Cash at start (₹)", ${rupees('t.cash_received_paise')} AS "Cash received (₹)",
             ${rupees(refunded)} AS "Cash refunded (₹)", ${rupees('t.cash_paid_out_paise')} AS "Cash paid out (₹)",
             ${rupees('t.expected_cash_paise')} AS "Expected (₹)", ${rupees('t.counted_cash_paise')} AS "Counted (₹)",
             ${rupees('t.difference_paise')} AS "Difference (₹)", t.note AS "Note", t.closed_by AS "Closed by",
             ${at('t.closed_at')} AS "Closed on", ${at('t.reopened_at')} AS "Opened again on",
             t.reopen_reason AS "Opened again because"
        FROM ${sql.raw(table)} t WHERE t.clinic_id = ${c}::uuid`,
        ),
        sql` UNION ALL `,
      ),
    people: ['Closed by'],
  },
  {
    id: 'templates',
    title: 'Prescription templates',
    query: (c) => sql`
      SELECT t.created_at AS _at, t.id AS _id, t.name AS "Template", t.tag AS "Group", t.chief_complaints,
             t.diagnosis, t.advice, t.medications, t.follow_up
        FROM dk_templates_formulary_templates t WHERE t.clinic_id = ${c}::uuid`,
    rows: (raw) => {
      const words = (v: unknown) =>
        (Array.isArray(v) ? v : [])
          .map((x: unknown) => (typeof x === 'string' ? x : (x as Raw | null)?.text))
          .filter((x) => typeof x === 'string')
          .join('\n') || null;
      const before = {
        Template: raw.Template as string,
        Group: raw.Group as string,
        Complaints: words(raw.chief_complaints),
        Diagnosis: words(raw.diagnosis),
        Advice: words(raw.advice),
        'Follow-up': followUpText(raw.follow_up as RxDraft['follow_up']),
      };
      const medicines = medicineRows(raw.medications, before);
      return medicines.length > 0 ? medicines : medicineRows([{}], before);
    },
  },
];

export type ExportFileKind = 'prescription' | 'lab';

/**
 * The files that go with the records: the PDF of each approved prescription and the newest report of
 * each lab order, except an erased patient's, whose name is printed in them. `key` is where the file would be; an old prescription may have none (T-134).
 */
export const exportFiles = (clinicId: string): SQL => sql`
  SELECT t.created_at AS _at, t.id AS _id, 'prescription' AS kind, p.full_name AS patient,
         ${sql.raw(`to_char(t.approved_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')`)} AS day,
         'application/pdf' AS type,
         coalesce((SELECT s.pdf_storage_key FROM rx_share_tokens s
                    WHERE s.clinic_id = t.clinic_id AND s.prescription_id = t.id
                    ORDER BY s.created_at DESC LIMIT 1),
                  'clinics/' || t.clinic_id || '/rx/' || t.id || '/v' || t.version || '.pdf') AS key
    FROM prescriptions t ${join('encounters', 'e', 't.encounter_id')}
         ${join('patients', 'p', 'e.patient_id', 'e')}
   WHERE t.clinic_id = ${clinicId}::uuid AND t.status = 'approved' AND NOT ${ERASED}
  UNION ALL
  SELECT t.entered_at, t.id, 'lab', p.full_name,
         ${sql.raw(`to_char(t.entered_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')`)}, t.file_type, t.file_key
    FROM dk_lab_lite_results t
    JOIN dk_lab_lite_orders o ON o.clinic_id = t.clinic_id AND o.id = t.order_id AND o.result_version = t.version
         ${join('patients', 'p', 'o.patient_id')}
   WHERE t.clinic_id = ${clinicId}::uuid AND t.file_key IS NOT NULL AND NOT ${ERASED}`;

const EXTENSION: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
};

/** A name that Windows, Mac and Android accept. The start of the id keeps two files apart. */
export function exportFileName(file: {
  kind: ExportFileKind;
  day: string;
  patient: string | null;
  id: string;
  type: string;
}): string {
  const folder = file.kind === 'lab' ? 'Lab reports' : 'Prescriptions';
  const patient = (file.patient ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
    .trim();
  const name = [file.day, patient, file.id.slice(0, 8)].filter(Boolean).join(' ');
  return `${folder}/${name}.${EXTENSION[file.type] ?? 'bin'}`;
}
