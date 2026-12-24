import { SectionTitle } from './SectionTitle';

export function PrivacySection({ dataRegion }: { dataRegion: string }) {
  return (
    <section id="set-privacy" className="flex max-w-2xl flex-col gap-3">
      <SectionTitle>Data and privacy</SectionTitle>
      <p>
        Patient records are stored in India ({dataRegion}). Each clinic can see only its own
        records.
      </p>
      <p>Recordings are never kept long-term. They are deleted within 5 minutes.</p>
      <p>You can export or erase a patient&apos;s records from the Patients page.</p>
    </section>
  );
}
