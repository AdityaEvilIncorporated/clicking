import type {
  InvoiceStatus,
  LineItemCategory,
  PaymentMethod,
} from '../api/schemas';

export interface BillingConfigDto {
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
}

export interface BillingInvoiceDto {
  id: string;
  clinic_id: string;
  encounter_id: string | null;
  patient_id: string;
  patient_name: string;
  patient_phone: string;
  token_number: number | null;
  invoice_number: string;
  invoice_date: string;
  seq_number: number;
  status: InvoiceStatus;
  payment_method: PaymentMethod | null;
  upi_reference: string | null;
  clinic_gstin: string | null;
  subtotal_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  total_paise: number;
  paid_paise: number;
  refunded_paise: number;
  remaining_paid_paise: number;
  note: string | null;
  issued_at: string;
  paid_at: string | null;
  upi_uri?: string | null;
  line_items: BillingLineItemDto[];
  refunds: BillingRefundDto[];
}

export interface BillingTotalsDto {
  total_paise: number;
  net_paise: number;
  cash_paise: number;
  upi_paise: number;
  card_paise: number;
  other_paise: number;
  pending_paise: number;
  refunded_paise: number;
  paid_count: number;
  due_count: number;
  invoice_count: number;
}

export interface BillingSummaryDto {
  ok: true;
  date: string;
  clinic_name: string;
  config: BillingConfigDto;
  totals: BillingTotalsDto;
  invoices: BillingInvoiceDto[];
}

export interface BillingPatientOptionDto {
  id: string;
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
  refunds: BillingRefundDto[];
}
