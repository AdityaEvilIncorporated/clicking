import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { clearPdfSaves, offerPdf, savePdf, useRxPdfSaves, type RxPdfSave } from './rx-pdf-saves';

function snapshot(): readonly RxPdfSave[] {
  let out: readonly RxPdfSave[] = [];
  function Probe() {
    out = useRxPdfSaves();
    return null;
  }
  renderToString(createElement(Probe));
  return out;
}

describe('rx-pdf-saves', () => {
  it('clears pending, failed, and missing PDF save entries on clearPdfSaves (sign-out)', async () => {
    const fail = vi.fn(async () => {
      throw new Error('offline');
    });
    await savePdf({ prescriptionId: 'rx-1', token: 1, version: 1, run: fail });
    offerPdf({ prescriptionId: 'rx-2', token: 2, version: 1, run: async () => undefined });
    expect(snapshot().map((s) => `${s.prescriptionId}:${s.state}`)).toEqual([
      'rx-1:failed',
      'rx-2:missing',
    ]);

    clearPdfSaves();
    expect(snapshot()).toEqual([]);

    // After clearing, both rx-1 and rx-2 can be re-added without hitting dedupe/running state.
    offerPdf({ prescriptionId: 'rx-2', token: 2, version: 1, run: async () => undefined });
    expect(snapshot().map((s) => s.prescriptionId)).toEqual(['rx-2']);

    const retryRun = vi.fn(async () => undefined);
    await savePdf({ prescriptionId: 'rx-1', token: 1, version: 1, run: retryRun });
    expect(retryRun).toHaveBeenCalledTimes(1);
    clearPdfSaves();
  });

  it('ignores in-flight savePdf rejection after clearPdfSaves (sign-out race)', async () => {
    let rejectInFlight!: (err: Error) => void;
    const inFlight = new Promise<void>((_, reject) => {
      rejectInFlight = reject;
    });

    const pending = savePdf({
      prescriptionId: 'rx-inflight',
      token: 3,
      version: 1,
      run: () => inFlight,
    });
    expect(snapshot().map((s) => `${s.prescriptionId}:${s.state}`)).toEqual(['rx-inflight:saving']);

    clearPdfSaves();
    rejectInFlight(new Error('401 signed out'));
    await pending;

    expect(snapshot()).toEqual([]);
  });
});
