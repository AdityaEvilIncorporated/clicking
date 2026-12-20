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

export interface DaySummaryDto {
  ok: true;
  date: string;
  default_fee_paise: number;
  totals: FeeTotalsDto;
  entries: PaidFeeEntryDto[];
  unpaid: UnpaidVisitDto[];
  day_closed: boolean;
  closed_at: string | null;
}

export interface RecordFeePayload {
  encounter_id: string;
  fee_status: FeeStatus;
  amount_paise: number;
  upi_reference?: string | null;
  note?: string | null;
}
