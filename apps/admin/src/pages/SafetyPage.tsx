import { Table, cn } from '@clinic-os/ui';
import { Loaded, SomaPage } from '../components/SomaPage';
import { getAdminSafety, type AdminSafetyResponse, type SafetyLock } from '../lib/admin-api';
import { useLoad } from '../lib/use-load';

const STATE: Record<SafetyLock['state'], { word: string; tone: string }> = {
  on: { word: 'On', tone: 'text-soma-ink' },
  some_off: { word: 'Off at a clinic', tone: 'text-soma-amber' },
  problem: { word: 'Needs fixing', tone: 'text-soma-red' },
  unknown: { word: 'Could not check', tone: 'text-soma-amber' },
};

/** Shows the locks. The prescription checks are switched on each clinic's own page (D-067). */
export function SafetyPage({ initialSafety }: { initialSafety?: AdminSafetyResponse }) {
  const { data, failed, reload } = useLoad(getAdminSafety, initialSafety);
  return (
    <SomaPage
      title="Safety"
      intro="These rules protect patients. A Super Admin can switch the prescription checks off for one clinic, under Clinics. Nobody can switch off the others."
    >
      <Loaded label="Checking the locks" data={data} failed={failed} onRetry={() => void reload()}>
        {({ locks }) => (
          <Table
            caption="Safety locks and their state now"
            rows={locks}
            rowKey={(l) => l.key}
            minWidth={620}
            columns={[
              {
                id: 'lock',
                header: 'Lock',
                cell: (l) => <strong className="font-semibold">{l.title}</strong>,
              },
              {
                id: 'state',
                header: 'Now',
                cell: (l) => (
                  <span className={cn('whitespace-nowrap font-semibold', STATE[l.state].tone)}>
                    {STATE[l.state].word}
                  </span>
                ),
              },
              { id: 'detail', header: 'What it does', cell: (l) => l.detail },
            ]}
          />
        )}
      </Loaded>
    </SomaPage>
  );
}
