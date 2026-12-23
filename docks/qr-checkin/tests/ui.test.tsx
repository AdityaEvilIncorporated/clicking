import { DockProvider, DockRoute } from '@clinic-os/dock-sdk/react';
import { renderToString } from 'react-dom/server';
import { prerender } from 'react-dom/static';
import { describe, expect, it } from 'vitest';
import { ui } from '../ui';
import type { QrSubmissionItem } from '../ui/api-client';
import { SubmissionList, SubmissionReview } from '../ui/SubmissionList';

const item: QrSubmissionItem = {
  id: '00000000-0000-4000-8000-000000000901',
  status: 'unverified',
  fullName: 'Test Walk-in',
  ageYears: 40,
  sex: 'female',
  maskedPhone: '••••••0101',
  symptomChip: 'Fever',
  requestedWhatsapp: true,
  requestedAmbient: false,
  language: 'en',
  checkinNumber: 'Q-7',
  queueToken: null,
  patientId: null,
  patientName: null,
  encounterId: null,
  checkedInAt: '2026-12-24T04:00:00Z',
};
const noop = async () => undefined;

async function html(enabled: string[]): Promise<string> {
  const { prelude } = await prerender(
    <DockProvider docks={[ui]} enabled={enabled}>
      <DockRoute path="/qr-checkin" />
    </DockProvider>,
  );
  return new Response(prelude).text();
}

describe('qr-checkin ui', () => {
  it('shows the LockedFeatureCard when the clinic lacks the dock', async () => {
    const out = await html([]);
    expect(out).toContain('QR Self Check-In is not active');
    expect(out).not.toContain('data-dock-page');
  });

  it('lazy-loads the page when the dock is enabled', async () => {
    const out = await html(['qr-checkin']);
    expect(out).toContain('data-dock-page="qr-checkin"');
  });

  it('separates check-ins waiting for reception from handled ones', () => {
    const out = renderToString(
      <SubmissionList
        submissions={[
          item,
          { ...item, id: 'x', status: 'confirmed', checkinNumber: 'Q-6', queueToken: 'A-12' },
        ]}
        loading={false}
        loadFailed={false}
        onChanged={noop}
      />,
    );
    expect(out).toContain('Waiting to be confirmed');
    expect(out).toContain('Q-7');
    expect(out).toContain('Done today');
    expect(out).toContain('A-12');
  });

  it('preselects no patient and no consent, and offers only the consents the visitor ticked', () => {
    const out = renderToString(
      <SubmissionReview
        item={item}
        onDone={noop}
        initialCandidates={[
          {
            id: 'p1',
            fullName: 'Test Existing',
            ageYears: 41,
            sex: 'female',
            maskedPhone: '••••••0101',
            samePhone: true,
          },
        ]}
      />,
    );
    expect(out).toContain('Test Existing');
    expect(out).toContain('New patient');
    expect(out).toContain('Prescription on WhatsApp');
    expect(out).not.toContain('Voice-assisted notes');
    expect(out).not.toMatch(/checked=""/);
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>Add to queue/);
  });
});
