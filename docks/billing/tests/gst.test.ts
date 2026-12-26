import { describe, expect, it } from 'vitest';
import {
  calculateFeeWithGst,
  calculateInclusiveLineItem,
  calculateInvoiceTotals,
  rupeesInWords,
} from '../api/schemas';
import { effectiveDefaultGstBps } from '../manifest';

describe('billing GST auto-calculation helpers (T-158)', () => {
  it('computes effectiveDefaultGstBps respecting gst_enabled', () => {
    expect(
      effectiveDefaultGstBps({ gst_enabled: false, default_gst_rate: '18', default_gst_bps: 1800 }),
    ).toBe(0);
    expect(
      effectiveDefaultGstBps({ gst_enabled: true, default_gst_rate: '18', default_gst_bps: 0 }),
    ).toBe(1800);
    expect(
      effectiveDefaultGstBps({ gst_enabled: true, default_gst_rate: '5', default_gst_bps: 1800 }),
    ).toBe(500);
    expect(
      effectiveDefaultGstBps({ gst_enabled: true, default_gst_rate: '0', default_gst_bps: 1200 }),
    ).toBe(1200);
  });

  it.each([0, 500, 1200, 1800, 2800])(
    'extracts inclusive GST cleanly with zero rounding leak at %d bps',
    (bps) => {
      for (const gross of [100_00, 333_33, 500_00, 999_99, 1_500_01]) {
        const line = calculateInclusiveLineItem({
          category: 'consultation',
          description: 'OPD Consultation',
          quantity: 1,
          unit_price_paise: gross,
          gst_bps: bps,
        });
        expect(line.taxable_paise + line.cgst_paise + line.sgst_paise).toBe(gross);
        expect(line.line_total_paise).toBe(gross);
        expect(Math.abs(line.sgst_paise - line.cgst_paise)).toBeLessThanOrEqual(1);
      }
    },
  );

  it('computes exclusive and inclusive consultation fees with DB-safe unit_price_paise', () => {
    const off = calculateFeeWithGst(500_00, 0, 'exclusive');
    expect(off).toMatchObject({
      subtotal_paise: 500_00,
      cgst_paise: 0,
      sgst_paise: 0,
      total_paise: 500_00,
    });

    const excl = calculateFeeWithGst(500_00, 1800, 'exclusive');
    expect(excl).toMatchObject({
      subtotal_paise: 500_00,
      cgst_paise: 45_00,
      sgst_paise: 45_00,
      total_paise: 590_00,
    });
    expect(excl.line_items[0]?.taxable_paise).toBe(
      (excl.line_items[0]?.quantity ?? 0) * (excl.line_items[0]?.unit_price_paise ?? 0),
    );

    const incl = calculateFeeWithGst(590_00, 1800, 'inclusive');
    expect(incl).toMatchObject({
      subtotal_paise: 500_00,
      cgst_paise: 45_00,
      sgst_paise: 45_00,
      total_paise: 590_00,
    });
    expect(incl.line_items[0]?.taxable_paise).toBe(incl.line_items[0]?.unit_price_paise);

    // Multi-line exclusive matches existing calculateInvoiceTotals.
    const multi = calculateInvoiceTotals([
      {
        category: 'consultation',
        description: 'OPD',
        quantity: 1,
        unit_price_paise: 500_00,
        gst_bps: 1800,
      },
      {
        category: 'procedure',
        description: 'ECG',
        quantity: 2,
        unit_price_paise: 250_00,
        gst_bps: 1200,
      },
    ]);
    expect(multi.subtotal_paise).toBe(1_000_00);
    expect(multi.cgst_paise + multi.sgst_paise).toBe(150_00);
    expect(multi.total_paise).toBe(1_150_00);
  });

  it('formats Indian rupees in words accurately', () => {
    expect(rupeesInWords(0)).toBe('Rupees Zero Only');
    expect(rupeesInWords(590_00)).toBe('Rupees Five Hundred Ninety Only');
    expect(rupeesInWords(590_50)).toBe('Rupees Five Hundred Ninety and Fifty Paise Only');
    expect(rupeesInWords(1_25_000_00)).toBe('Rupees One Lakh Twenty Five Thousand Only');
    expect(rupeesInWords(2_00_00_000_00)).toBe('Rupees Two Crore Only');
  });

  it('keeps inclusive totals exact for ₹100, ₹250, and multi-quantity items with zero 1-paisa drift', () => {
    const r100 = calculateInvoiceTotals(
      [
        {
          category: 'consultation',
          description: 'OPD Consultation',
          quantity: 1,
          unit_price_paise: 100_00,
          gst_bps: 1800,
        },
      ],
      'inclusive',
    );
    expect(r100.total_paise).toBe(100_00);
    expect(r100.subtotal_paise + r100.cgst_paise + r100.sgst_paise).toBe(100_00);

    const r250 = calculateInvoiceTotals(
      [
        {
          category: 'procedure',
          description: 'ECG',
          quantity: 1,
          unit_price_paise: 250_00,
          gst_bps: 1800,
        },
      ],
      'inclusive',
    );
    expect(r250.total_paise).toBe(250_00);
    expect(r250.subtotal_paise + r250.cgst_paise + r250.sgst_paise).toBe(250_00);

    const qty2 = calculateInvoiceTotals(
      [
        {
          category: 'procedure',
          description: 'Dressing',
          quantity: 2,
          unit_price_paise: 100_00,
          gst_bps: 1800,
        },
      ],
      'inclusive',
    );
    const line = qty2.line_items[0];
    expect(line?.quantity).toBe(2);
    expect(line?.description).toBe('Dressing');
    expect(line?.taxable_paise).toBe(2 * (line?.unit_price_paise ?? 0));
    expect(qty2.total_paise).toBe(200_00);
    expect(qty2.subtotal_paise + qty2.cgst_paise + qty2.sgst_paise).toBe(200_00);
  });

  it('rejects out-of-range gstBps in calculateFeeWithGst instead of clamping', () => {
    expect(() => calculateFeeWithGst(500_00, -1, 'exclusive')).toThrow();
    expect(() => calculateFeeWithGst(500_00, 2801, 'inclusive')).toThrow();
  });
});
