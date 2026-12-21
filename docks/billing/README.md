# @clinic-os/dock-billing

V1 dock implementing Stitch `a6_billing_day_close/code.html` at `/billing`:

- **Itemized OPD invoices** (consultation, procedure, consumable, other) with deterministic integer-paise GST (`CGST + SGST` rounded half-up, zero rounding leak).
- **Optional GSTIN**, configurable `default_gst_bps` (0–2800), sequential IST invoice numbers (`INV-YYYYMMDD-NNNN`), and `allow_refunds` guard via Port 6 `settings`.
- **Client-side UPI QR modal** (`upi://pay?...`) rendered as an inline SVG via zero-dependency ISO/IEC 18004 encoder (`ui/qr.ts`) — zero external QR CDNs.
- **Printable GST receipt modal** and **partial/full refunds** capped at `remaining_paid_paise` (`owner` / `receptionist` only).
- **Port 1 isolation**: emits `invoice.paid` to `event_outbox` and consumes `encounter.created`; declares `capabilities.provides: []` so capability uniqueness holds alongside `fee-tally` (`payments.record`).
- **Three-table forced RLS**: `dk_billing_invoices`, `dk_billing_line_items`, `dk_billing_refunds` (all `app.enable_dock_rls(..., 'billing')`), covered by `tests/isolation.db.test.ts`.
