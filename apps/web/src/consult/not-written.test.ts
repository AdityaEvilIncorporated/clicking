import type { RxDraft, RxDraftDrug } from '@clinic-os/schemas';
import { describe, expect, it } from 'vitest';
import { formatNotWritten } from '../lib/rx-pdf/format';
import { blockedReason } from './blocked';
import { renderMedLine } from './rx-text';

const MED: RxDraftDrug = {
  brand: 'Made-up 500',
  generic_salt: null,
  dose: null,
  frequency: 'BD',
  duration: null,
  route: null,
  instructions: null,
  source_quote: null,
  confidence: null,
};
const RX: RxDraft = {
  chief_complaints: [],
  diagnosis: [],
  investigations: [],
  advice: [],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: null,
  audio_quality: null,
  medications: [MED],
};

describe('a prescription with a missing dose (D-067)', () => {
  it('blocks, unless the clinic’s check is off', () => {
    const open = { ungrounded: 0, repeated: 0, alerts: [] };
    expect(blockedReason(RX, open)).toBe('2 missing fields');
    expect(blockedReason(RX, { ...open, missingAllowed: true })).toBeNull();
    expect(blockedReason(RX, { ...open, missingAllowed: true, ungrounded: 1 })).not.toBeNull();
  });

  it('says on the paper what was not written, and keeps what was', () => {
    expect(renderMedLine(MED, 'en').text).toBe('Dose pending');
    expect(renderMedLine(MED, 'en', true).text).toBe('BD · Not written: dose, number of days');
    expect(formatNotWritten(MED, 'hi')).toBe('नहीं लिखा: खुराक, कितने दिन');
    expect(
      formatNotWritten({ ...MED, dose: '1 tablet', duration: { value: 3, unit: 'days' } }, 'en'),
    ).toBeNull();
  });
});
