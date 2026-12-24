import type { RxDraft } from '@clinic-os/schemas';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ConsultWorkspaceDto } from '../../lib/consult-api';
import { RxPaper } from './RxPaper';

const RX: RxDraft = {
  chief_complaints: [],
  diagnosis: [],
  investigations: [],
  advice: [],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: null,
  audio_quality: null,
  medications: [],
};

const WORKSPACE = {
  encounter: { created_at: '2026-12-19T09:00:00.000Z' },
  patient: { full_name: 'Test Patient', age_years: 40, sex: 'male' },
  clinic: {
    name: 'Test Clinic',
    letterhead: { mode: 'blank', top_margin_mm: 28 },
    doctor_name: 'Dr. Test',
    doctor_profile: null,
  },
} as unknown as ConsultWorkspaceDto;

describe('RxPaper draft mark', () => {
  it('prints as a draft unless it is told the prescription is approved', () => {
    const paper = { workspace: WORKSPACE, rx: RX, lang: 'en' } as const;
    const draft = 'Draft, not approved';
    expect(renderToStaticMarkup(<RxPaper {...paper} />)).toContain(draft);
    expect(renderToStaticMarkup(<RxPaper {...paper} approved={false} />)).toContain(draft);
    expect(renderToStaticMarkup(<RxPaper {...paper} approved />)).not.toContain(draft);
  });
});
