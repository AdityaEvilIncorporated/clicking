import { UserCheck } from 'lucide-react';
import { manifest } from '../manifest';

export default function PatientPortalPage() {
  return (
    <section
      data-dock-page="patient-portal"
      className="p-gutter-xl max-w-3xl flex flex-col gap-gutter-lg"
    >
      <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col gap-gutter-md shadow-card">
        <div className="flex items-center justify-between gap-gutter-md">
          <div className="flex items-center gap-gutter-md">
            <span className="w-10 h-10 rounded-lg bg-light-primary-container text-light-on-primary-container flex items-center justify-center shrink-0">
              <UserCheck className="w-5 h-5" aria-hidden="true" />
            </span>
            <div>
              <h1 className="font-headline text-headline-md text-light-on-surface">
                {manifest.name}
              </h1>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Roadmap Shell Module · Early Access Preview
              </p>
            </div>
          </div>
          <span className="px-gutter-sm py-gutter-xs rounded-full bg-light-secondary-container text-light-on-secondary-container font-label text-label-sm">
            Coming Soon
          </span>
        </div>
        <p className="font-body text-body-md text-light-on-surface-variant">
          {manifest.description}
        </p>
        <div className="border-t border-light-outline-variant pt-gutter-md flex items-center justify-between gap-gutter-md flex-wrap">
          <span className="font-body text-body-sm text-light-on-surface-variant">
            Longitudinal patient portal workflows are queued for V3. Manage dock requests from Docks
            &amp; My Plan.
          </span>
          <a
            href="/docks"
            className="min-h-[36px] px-gutter-md inline-flex items-center rounded bg-light-surface-container text-light-on-surface border border-light-outline-variant font-label text-label-sm hover:bg-light-surface-container-high transition-colors duration-state-change"
          >
            View in Docks &amp; My Plan
          </a>
        </div>
      </div>
    </section>
  );
}
