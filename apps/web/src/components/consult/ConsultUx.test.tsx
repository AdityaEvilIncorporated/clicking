import { DockProvider } from '@clinic-os/dock-sdk/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ConsultDraft } from '../../consult/useConsultDraft';
import type { ConsultQueueItemDto, ConsultWorkspaceDto } from '../../lib/consult-api';
import { ApproveBar } from './ApproveBar';
import { QueuePanel } from './QueuePanel';

const EMPTY_RX = {
  chief_complaints: [],
  diagnosis: [],
  investigations: [],
  advice: [],
  prior_meds_mentioned_not_prescribed: [],
  follow_up: null,
  audio_quality: null,
  medications: [],
};

const makeDraft = (overrides: {
  encounterStatus?: ConsultWorkspaceDto['encounter']['status'];
  approved?: boolean;
}) =>
  ({
    workspace: {
      encounter: { id: 'enc-1', status: overrides.encounterStatus ?? 'in_consult', vitals: {} },
      patient: { id: 'pat-1', full_name: 'Test Patient' },
      clinic: { id: 'cli-1', name: 'Test Clinic', letterhead: { mode: 'blank' } },
    },
    approved: overrides.approved
      ? {
          prescription: {
            id: 'rx-1',
            version: 1,
            status: 'approved',
            structured_rx: EMPTY_RX,
            edit_diff: null,
            approved_at: '2026-12-26T00:00:00.000Z',
            approved_by: 'doc-1',
            approver: {
              name: 'Dr. Test',
              qualifications: ['MBBS'],
              council: 'Test Council',
              registration_number: 'T-1',
            },
          },
          safety_alerts: [],
          handoff: { encounter_id: 'enc-1', prescription_id: 'rx-1', version: 1 },
        }
      : null,
    approving: false,
    saving: false,
    saveState: 'none',
    error: null,
    note: null,
    saveDraft: async () => undefined,
    approve: async () => undefined,
    dismissError: () => undefined,
    notify: () => undefined,
  }) as unknown as ConsultDraft;

const NEXT_PATIENT: ConsultQueueItemDto = {
  encounter_id: 'enc-2',
  token_number: 2,
  status: 'waiting',
  queue_position: 1,
  created_at: '2026-12-26T00:00:00.000Z',
  patient: { id: 'pat-2', full_name: 'Test Next', age_years: 30, sex: 'female', allergies: [] },
};

describe('ApproveBar (T-154)', () => {
  const wrap = (node: React.ReactNode) => (
    <DockProvider docks={[]} enabled={[]}>
      {node}
    </DockProvider>
  );

  it('shows Complete consultation as the filled button when approved and nobody is waiting', () => {
    const html = renderToStaticMarkup(
      wrap(
        <ApproveBar
          draft={makeDraft({ approved: true })}
          blocked={null}
          waiting={false}
          lang="en"
          nextPatient={null}
          onNavigate={() => undefined}
        />,
      ),
    );
    expect(html).toContain('Complete consultation');
    expect(html).not.toContain('Next: Test Next');
  });

  it('shows Complete consultation alongside Next patient when approved and someone is waiting', () => {
    const html = renderToStaticMarkup(
      wrap(
        <ApproveBar
          draft={makeDraft({ approved: true })}
          blocked={null}
          waiting={false}
          lang="en"
          nextPatient={NEXT_PATIENT}
          onNavigate={() => undefined}
        />,
      ),
    );
    expect(html).toContain('Complete consultation');
    expect(html).toContain('Next: Test Next');
  });

  it('shows Close visit when reopening an already-completed encounter', () => {
    const html = renderToStaticMarkup(
      wrap(
        <ApproveBar
          draft={makeDraft({ encounterStatus: 'completed', approved: false })}
          blocked={null}
          waiting={false}
          lang="en"
          nextPatient={null}
          onNavigate={() => undefined}
        />,
      ),
    );
    expect(html).toContain('Close visit');
    expect(html).toContain('Approve');
  });
});

describe('QueuePanel (T-154)', () => {
  it('marks completed visits clearly with Done', () => {
    const html = renderToStaticMarkup(
      <QueuePanel
        activeId="enc-1"
        onOpen={() => undefined}
        onClose={() => undefined}
        items={[
          { ...NEXT_PATIENT, encounter_id: 'enc-1', token_number: 1, status: 'in_consult' },
          { ...NEXT_PATIENT, encounter_id: 'enc-2', token_number: 2, status: 'completed' },
          { ...NEXT_PATIENT, encounter_id: 'enc-3', token_number: 3, status: 'waiting' },
        ]}
      />,
    );
    expect(html).toContain('Now');
    expect(html).toContain('#2 · Done');
    expect(html).toContain('#3');
    expect(html).not.toContain('#3 · Done');
  });
});
