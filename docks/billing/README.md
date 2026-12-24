# @clinic-os/dock-billing

V1 dock implementing Stitch `a6_billing_day_close/code.html` at `/billing`:

- **Itemized OPD invoices** (consultation, procedure, consumable, other) with deterministic integer-paise GST (`CGST + SGST` rounded half-up, zero rounding leak).
- **Optional GSTIN**, configurable `default_gst_bps` (0–2800), sequential IST invoice numbers (`INV-YYYYMMDD-NNNN`), and `allow_refunds` guard via Port 6 `settings`.
- **Client-side UPI QR modal** (`upi://pay?...`) rendered as an inline SVG via zero-dependency ISO/IEC 18004 encoder (`ui/qr.ts`) — zero external QR CDNs.
- **Several payments per bill** (T-097): `dk_billing_payments` holds each payment's method, amount, time and person. Triggers in `0002` work out paid, part paid and due from those rows, and refuse payments above the bill or refunds above what was paid. The cash handed over is stored apart from the amount paid.
- **Day totals and day close**: money counts on the IST day and method it moved, so a refund comes off the day and method it was paid out. `dk_billing_day_closes` keeps opening, expected and counted cash; a difference needs a note. A closed day takes no payment, refund or new bill until an owner reopens it (audited).
- **Cash paid out** (T-115): `dk_billing_cash_outs` holds what left the drawer, what for and who did it. A mistake is cancelled with a reason, never deleted. Expected cash = opening cash + cash received - cash refunded - cash paid out.
- **Fee taken at the front desk** (T-115): `api/visit-payments.ts` turns it into one paid bill with a consultation line and no GST. A bill that staff already made for the visit is left for them to settle here.
- **Printable GST receipt modal** and **partial/full refunds** capped at `remaining_paid_paise` (`owner` / `receptionist` only).
- **Port 1 isolation**: emits one `invoice.paid` per payment to `event_outbox` (that payment's amount and method, so a split bill sends two) and consumes `encounter.created`; provides `payments.bill` to the front desk (Fee Tally provides `payments.record`; a capability name has one provider).
- **Forced RLS on every table**: `dk_billing_invoices`, `dk_billing_line_items`, `dk_billing_payments`, `dk_billing_refunds`, `dk_billing_day_closes`, `dk_billing_cash_outs` (all `app.enable_dock_rls(..., 'billing')`), covered by `tests/isolation.db.test.ts`.

## One payment, one place

A clinic can have both Fee Tally and Billing on. A payment is then counted once, by these rules, which the database enforces:

1. **While Billing is on, payments are taken only in Billing.** Fee Tally refuses new payments and shows a link to Billing. What it took earlier stays there.
2. **A visit already paid in one is refused in the other.** Each dock looks for the other's `invoice.paid` event for that visit in `event_outbox` (`billing:…` and `fee-tally:…` keys); neither reads the other's tables.
3. Billing links a new bill to the patient's visit of that day by itself. If that visit was paid in Fee Tally, the bill is refused until staff say that it is for something else.

On the day a clinic switches Billing on, close the day in Fee Tally first and enter its counted cash as Billing's opening cash.
