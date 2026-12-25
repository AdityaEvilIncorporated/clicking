import { DownloadData } from './DownloadData';
import { SectionTitle } from './SectionTitle';
import type { Settings } from './useSettings';

export function PrivacySection({ settings }: { settings: Settings }) {
  return (
    <section id="set-privacy" className="flex max-w-2xl flex-col gap-3">
      <SectionTitle>Data and privacy</SectionTitle>
      <p>
        Patient records are stored in India ({settings.dataRegion}). Each clinic can see only its
        own records.
      </p>
      <p>Recordings are never kept long-term. They are deleted within 5 minutes.</p>
      <p>You can export or erase one patient&apos;s records from the Patients page.</p>
      <div className="mt-5">
        {settings.canEdit ? (
          <DownloadData clinicName={settings.form.clinicName} />
        ) : (
          <p>The clinic&apos;s owner can download all of the clinic&apos;s data here.</p>
        )}
      </div>
    </section>
  );
}
