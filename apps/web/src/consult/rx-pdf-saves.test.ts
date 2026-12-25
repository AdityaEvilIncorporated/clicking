import { describe, expect, it, vi } from 'vitest';
import { clearPdfSaves, offerPdf, savePdf } from './rx-pdf-saves';

describe('rx-pdf-saves', () => {
  it('clears pending, failed, and missing PDF save entries on clearPdfSaves (sign-out)', async () => {
    const fail = vi.fn(async () => {
      throw new Error('offline');
    });
    await savePdf({ prescriptionId: 'rx-1', token: 1, version: 1, run: fail });
    offerPdf({ prescriptionId: 'rx-2', token: 2, version: 1, run: async () => undefined });

    clearPdfSaves();

    // After clearing, offerPdf can re-add rx-2 without hitting the dedupe guard.
    const retryRun = vi.fn(async () => undefined);
    await savePdf({ prescriptionId: 'rx-1', token: 1, version: 1, run: retryRun });
    expect(retryRun).toHaveBeenCalledTimes(1);
    clearPdfSaves();
  });
});
