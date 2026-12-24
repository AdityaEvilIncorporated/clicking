import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  AdminKpiSkeleton,
  AppBootLoader,
  ApproveActionButton,
  ClinicalToast,
  ConsultExtractingSkeleton,
  DockToggleSwitch,
  EmptyQueueState,
  LiveSidebarPreview,
  LockedFeatureCard,
  MicBlockedRecovery,
  OfflineHairlineBar,
  QueueSkeleton,
  ScribeRecordingBar,
  TableSkeleton,
  formatElapsedTime,
} from './index';

describe('@clinic-os/ui motion & states components', () => {
  it('formats elapsed recording times as MM:SS', () => {
    expect(formatElapsedTime(0)).toBe('00:00');
    expect(formatElapsedTime(134)).toBe('02:14');
    expect(formatElapsedTime(-5)).toBe('00:00');
  });

  it('renders ScribeRecordingBar in idle, recording, and paused states', () => {
    const idleHtml = renderToString(<ScribeRecordingBar state="idle" />);
    expect(idleHtml).toContain('Start Recording');

    const recordingHtml = renderToString(
      <ScribeRecordingBar state="recording" elapsedSeconds={134} />,
    );
    expect(recordingHtml).toContain('Listening');
    expect(recordingHtml).toContain('02:14');
    expect(recordingHtml).toContain('anim-breathe');
    expect(recordingHtml).toContain('anim-wave');
    expect(recordingHtml).toContain('Finish');

    const pausedHtml = renderToString(<ScribeRecordingBar state="paused" elapsedSeconds={65} />);
    expect(pausedHtml).toContain('Paused');
    expect(pausedHtml).toContain('01:05');
  });

  it('renders ConsultExtractingSkeleton in extracting and populated states (silence = verified)', () => {
    const extractingHtml = renderToString(<ConsultExtractingSkeleton state="extracting" />);
    expect(extractingHtml).toContain('shimmer-box');
    expect(extractingHtml).toContain('Structuring prescription');
    expect(extractingHtml).toContain('h-10');
    expect(extractingHtml).toContain('h-11');

    const populatedHtml = renderToString(
      <ConsultExtractingSkeleton
        state="populated"
        data={{
          complaints: 'Fever, dry cough x 3d',
          diagnosis: 'Acute Viral Fever',
          medicines: [
            {
              id: 'm1',
              name: 'Dolo 650 Tab',
              frequency: '1-1-1',
              timing: 'After food',
              duration: '5d',
            },
            {
              id: 'm2',
              name: 'Pan-D Cap',
              frequency: null,
              timing: 'Before food',
              duration: '5d',
            },
            {
              id: 'm3',
              name: 'Montair LC Tab',
              frequency: '0-0-1',
              timing: 'Night',
              duration: '5d',
            },
          ],
        }}
      />,
    );
    expect(populatedHtml).toContain('Dolo 650 Tab');
    expect(populatedHtml).toContain('Select dose');
    expect(populatedHtml).toContain('anim-attention-once');
    expect(populatedHtml).toContain('anim-surface-enter');
    // Anti-clutter law: silence = verified (zero Verified badges!)
    expect(populatedHtml).not.toContain('Verified');
  });

  it('renders ApproveActionButton across blocked, ready, saving, and approved states', () => {
    const blocked = renderToString(
      <ApproveActionButton state="blocked" blockedReason="1 missing dose" />,
    );
    expect(blocked).toContain('disabled=""');
    expect(blocked).toContain('1 missing dose');

    const ready = renderToString(<ApproveActionButton state="ready" />);
    expect(ready).toContain('Approve, Print &amp; Send');
    expect(ready).toContain('bg-clinical-teal');

    const saving = renderToString(<ApproveActionButton state="saving" />);
    expect(saving).toContain('aria-busy="true"');

    const approved = renderToString(<ApproveActionButton state="approved" />);
    expect(approved).toContain('Approved');
    expect(approved).toContain('bg-safety-green');
  });

  it('renders ClinicalToast only when visible', () => {
    expect(renderToString(<ClinicalToast visible={false} />)).toBe('');
    const html = renderToString(<ClinicalToast visible position="inline" />);
    expect(html).toContain('anim-toast-enter');
    expect(html).toContain('bg-obsidian');
    expect(html).toContain('Printed &amp; sent on WhatsApp');
  });

  it('renders DockToggleSwitch and LiveSidebarPreview', () => {
    const switchHtml = renderToString(
      <DockToggleSwitch checked onChange={() => undefined} label="Mini Pharmacy" />,
    );
    expect(switchHtml).toContain('role="switch"');
    expect(switchHtml).toContain('aria-checked="true"');
    expect(switchHtml).toContain('translate-x-5');

    const previewHtml = renderToString(
      <LiveSidebarPreview
        items={[
          { id: 'consult', label: 'Consult', enabled: true, active: true },
          { id: 'pharmacy', label: 'Mini Pharmacy', enabled: true },
          { id: 'tv', label: 'TV Board', enabled: false },
        ]}
      />,
    );
    expect(previewHtml).toContain('Consult');
    expect(previewHtml).toContain('Mini Pharmacy');
    expect(previewHtml).not.toContain('TV Board');
  });

  it('renders zero-CLS skeletons (AppBootLoader, QueueSkeleton, TableSkeleton, AdminKpiSkeleton)', () => {
    const bootHtml = renderToString(<AppBootLoader fullScreen={false} />);
    expect(bootHtml).toContain('Clinic OS');
    expect(bootHtml).toContain('bg-clinical-teal');

    const queueHtml = renderToString(<QueueSkeleton rows={4} />);
    expect(queueHtml).toContain('Token');
    expect(queueHtml.match(/h-14/g)).toHaveLength(4);

    const tableHtml = renderToString(<TableSkeleton rows={3} />);
    expect(tableHtml.match(/h-14/g)).toHaveLength(3);

    const kpiHtml = renderToString(<AdminKpiSkeleton cards={5} />);
    expect(kpiHtml.match(/min-h-\[108px\]/g)).toHaveLength(5);
  });

  it('renders edge & recovery states cleanly with zero Material Symbols or slot labels', () => {
    expect(renderToString(<OfflineHairlineBar offline={false} />)).toBe('');
    const offlineHtml = renderToString(<OfflineHairlineBar offline pendingCount={2} />);
    expect(offlineHtml).toContain('h-[28px]');
    expect(offlineHtml).toContain('Offline · 2 visits saved locally');

    const lockedHtml = renderToString(
      <LockedFeatureCard
        featureName="Mini Pharmacy"
        description="Enable FEFO batch tracking and Schedule H1 logs."
      />,
    );
    expect(lockedHtml).toContain('Mini Pharmacy is not active');
    expect(lockedHtml).toContain('Ask for this feature');

    const emptyHtml = renderToString(<EmptyQueueState />);
    expect(emptyHtml).toContain('No patients waiting');
    expect(emptyHtml).toContain('<kbd');

    const micHtml = renderToString(<MicBlockedRecovery onFallback={() => undefined} />);
    expect(micHtml).toContain('Microphone access blocked');
    expect(micHtml).toContain('Retry Microphone');
    expect(micHtml).toContain('Type or use Templates instead');

    const combined = offlineHtml + lockedHtml + emptyHtml + micHtml;
    expect(combined).not.toContain('material-symbols-outlined');
    expect(combined).not.toContain('slot:');
  });
});
