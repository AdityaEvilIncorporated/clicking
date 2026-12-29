import type { DayTotals, InvoiceStatus, LineItemCategory, PaymentMethod } from '../api/schemas';

export interface BillingConfigDto {
  gst_enabled?: boolean;
  default_gst_rate?: '0' | '5' | '12' | '18' | '28';
  gst_mode?: 'exclusive' | 'inclusive';
  clinic_gstin: string;
  default_gst_bps: number;
  upi_vpa: string;
  upi_payee_name: string;
  invoice_prefix: string;
  allow_refunds: boolean;
}

export interface BillingLineItemDto {
  id: string;
  invoice_id: string;
  category: LineItemCategory;
  description: string;
  quantity: number;
  unit_price_paise: number;
  gst_bps: number;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  line_total_paise: number;
  sort_order: number;
}

export interface BillingRefundDto {
  id: string;
  invoice_id: string;
  amount_paise: number;
  method: PaymentMethod;
  reason: string;
  reference: string | null;
  refunded_at: string;
  refunded_on: string;
}

export interface BillingPaymentDto {
  id: string;
  invoice_id: string;
  method: PaymentMethod;
  amount_paise: number;
  cash_tendered_paise: number | null;
  reference: string | null;
  received_by: string;
  received_at: string;
  received_on: string;
}

/** The bill a payment or refund belongs to. */
interface BillRefDto {
  invoice_number: string;
  invoice_date: string;
  patient_name: string;
}

export interface CashOutDto {
  id: string;
  amount_paise: number;
  purpose: string;
  paid_by: string;
  paid_at: string;
  cancelled_by: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
}

export interface BillingDayCloseDto {
  id: string;
  business_date: string;
  opening_cash_paise: number;
  cash_received_paise: number;
  cash_refunded_paise: number;
  cash_paid_out_paise?: number;
  expected_cash_paise: number;
  counted_cash_paise: number;
  difference_paise: number;
  note: string | null;
  closed_at: string;
}

export interface BillingInvoiceDto {
  id: string;
  clinic_id: string;
  encounter_id: string | null;
  patient_id: string;
  patient_code?: string;
  patient_name: string;
  patient_phone: string;
  doctor_id?: string | null;
  doctor_name?: string | null;
  doctor_cabin?: string | null;
  token_number: number | null;
  /** The clinic's own letters before a token number. */
  token_prefix?: string;
  invoice_number: string;
  invoice_date: string;
  seq_number: number;
  status: InvoiceStatus;
  clinic_gstin: string | null;
  subtotal_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  total_paise: number;
  paid_paise: number;
  refunded_paise: number;
  due_paise: number;
  remaining_paid_paise: number;
  note: string | null;
  write_off_reason?: string | null;
  issued_at: string;
  paid_at: string | null;
  upi_uri?: string | null;
  line_items: BillingLineItemDto[];
  payments: BillingPaymentDto[];
  refunds: BillingRefundDto[];
}

export interface BillingDoctorDto {
  id: string;
  name: string;
  cabin?: string | null;
}

export interface BillingByDoctorDto {
  doctor_id: string | null;
  doctor_name: string;
  bill_count: number;
  billed_paise: number;
  collected_paise: number;
  due_paise: number;
}

export interface UnbilledVisitDto {
  encounter_id: string;
  patient_id: string;
  patient_code?: string;
  patient_name: string;
  doctor_id?: string | null;
  doctor_name?: string | null;
  doctor_cabin?: string | null;
  token_number: number;
}

export interface BillingSummaryDto {
  ok: true;
  date: string;
  clinic_name: string;
  config: BillingConfigDto;
  /** By the day the money moved. */
  totals: DayTotals;
  /** Still due on this day's bills. */
  outstanding_paise: number;
  day_payments: (BillingPaymentDto & BillRefDto)[];
  day_refunds: (BillingRefundDto & BillRefDto)[];
  /** Cash paid out on this day, cancelled entries included. */
  cash_outs?: CashOutDto[];
  /** Their sum without the cancelled ones. */
  cash_paid_out_paise?: number;
  day_close: BillingDayCloseDto | null;
  can_reopen_day: boolean;
  can_write_off?: boolean;
  doctors?: BillingDoctorDto[];
  by_doctor?: BillingByDoctorDto[];
  /** This day's visits with no bill and no fee taken. */
  unbilled_visits?: UnbilledVisitDto[];
  /** Earlier days with bills still due, newest first. */
  earlier_due?: { date: string; bills: number; due_paise: number }[];
  /** Days of the month before with visits that nobody billed, newest first. */
  earlier_unbilled?: { date: string; visits: number }[];
  invoices: BillingInvoiceDto[];
}

/** One line in a patient's list of bills. */
export type PatientBillDto = Pick<
  BillingInvoiceDto,
  | 'id'
  | 'invoice_number'
  | 'invoice_date'
  | 'status'
  | 'total_paise'
  | 'paid_paise'
  | 'refunded_paise'
  | 'due_paise'
>;

export interface BillingPatientOptionDto {
  id: string;
  patient_code?: string;
  full_name: string;
  phone: string;
}

export interface BillingReceiptDto {
  clinic_name: string;
  clinic_gstin: string | null;
  upi_vpa: string | null;
  upi_payee_name: string;
  upi_uri: string | null;
  invoice: BillingInvoiceDto;
  line_items: BillingLineItemDto[];
  payments: BillingPaymentDto[];
  refunds: BillingRefundDto[];
}
