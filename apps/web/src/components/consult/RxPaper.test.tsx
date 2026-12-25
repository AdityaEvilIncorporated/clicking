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

describe('RxPaper letterhead (T-074)', () => {
  const logo = '/api/settings/logo?key=clinics%2Fc%2Flogos%2Fa.png';
  const paper = (mode: 'blank' | 'preprinted', paper_size: 'A4' | 'A5') =>
    renderToStaticMarkup(
      <RxPaper
        rx={RX}
        lang="en"
        workspace={
          {
            ...WORKSPACE,
            clinic: {
              ...WORKSPACE.clinic,
              address: '14 Test Road',
              city: 'Testpur',
              letterhead: { mode, paper_size, top_margin_mm: 28, logo_url: logo },
            },
          } as ConsultWorkspaceDto
        }
      />,
    );

  it.each(['A4', 'A5'] as const)('shows logo and address on %s blank paper only', (size) => {
    expect(paper('blank', size)).toContain('data-rx-logo');
    expect(paper('blank', size)).toContain('14 Test Road, Testpur');
    expect(paper('preprinted', size)).not.toContain('data-rx-logo');
    expect(paper('preprinted', size)).not.toContain('14 Test Road');
  });
});

describe('RxPaper doctor (T-116)', () => {
  const approver = {
    name: 'Dr. Approver',
    qualifications: ['MBBS'],
    council: 'Test Council',
    registration_number: 'T-1',
  };
  const paper = { workspace: WORKSPACE, rx: RX, lang: 'en' } as const;

  it('names the approver on an approved paper, never the reader', () => {
    const html = renderToStaticMarkup(<RxPaper {...paper} approved approver={approver} />);
    expect(html).toContain('Dr. Approver');
    expect(html).toContain('T-1');
    expect(html).not.toContain('Dr. Test');
  });

  it('names nobody when an approved paper has no saved doctor', () => {
    expect(renderToStaticMarkup(<RxPaper {...paper} approved />)).not.toContain('Dr. Test');
  });

  it('names the reader on a draft', () => {
    expect(renderToStaticMarkup(<RxPaper {...paper} approver={approver} />)).toContain('Dr. Test');
  });
});
