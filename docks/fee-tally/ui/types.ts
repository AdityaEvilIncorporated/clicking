export type FeeStatus = 'cash' | 'upi' | 'due';

export interface FeeTotalsDto {
  total_paise: number;
  cash_paise: number;
  upi_paise: number;
  pending_paise: number;
  paid_count: number;
  cash_count: number;
  upi_count: number;
  unpaid_count: number;
}

export interface PaidFeeEntryDto {
  entry_id: string;
  encounter_id: string;
  patient_id: string;
  patient_name: string;
  patient_phone: string;
  token_number: number;
  fee_status: 'cash' | 'upi';
  amount_paise: number;
  upi_reference: string | null;
  receipt_number: string | null;
  note: string | null;
  recorded_at: string;
  closed_at: string | null;
}

export interface UnpaidVisitDto {
  encounter_id: string;
  patient_id: string;
  patient_name: string;
  patient_phone: string;
  token_number: number;
  encounter_status: string;
  expected_amount_paise: number;
  note: string | null;
  created_at: string;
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

export interface DayCloseDto {
  id: string;
  business_date: string;
  /** Closed before cash was counted here, so the counts are null. */
  carried_over: boolean;
  opening_cash_paise: number | null;
  cash_received_paise: number;
  cash_paid_out_paise?: number;
  expected_cash_paise: number | null;
  counted_cash_paise: number | null;
  difference_paise: number | null;
  note: string | null;
  closed_at: string;
}

export interface DaySummaryDto {
  ok: true;
  date: string;
  default_fee_paise: number;
  totals: FeeTotalsDto;
  entries: PaidFeeEntryDto[];
  unpaid: UnpaidVisitDto[];
  /** Cash paid out on this day, cancelled entries included. */
  cash_outs?: CashOutDto[];
  /** Their sum without the cancelled ones. */
  cash_paid_out_paise?: number;
  day_closed: boolean;
  closed_at: string | null;
  day_close: DayCloseDto | null;
  can_reopen_day: boolean;
  /** The billing dock is on, so payments are taken there and not here. */
  billing_active: boolean;
}

export interface RecordFeePayload {
  encounter_id: string;
  fee_status: FeeStatus;
  amount_paise: number;
  upi_reference?: string | null;
  note?: string | null;
  seen_status: FeeStatus;
}
