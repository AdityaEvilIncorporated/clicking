import { useOffline } from '@clinic-os/offline/react';
import {
  MessageLine,
  OfflineMessage,
  SkeletonRows,
  WordAction,
  cn,
  Mark,
  useGlidingMark,
} from '@clinic-os/ui';
import { useEffect, useState } from 'react';
import { signOut } from '../lib/auth-client';
import type { AuditLogEntryDto, SettingsResponseDto } from '../lib/clinic-api';
import type { OwnerDocksPlanDto } from '../lib/owner-api';
import { ActivitySection } from '../settings/ActivitySection';
import { ClinicSection } from '../settings/ClinicSection';
import { ConsentSection } from '../settings/ConsentSection';
import { DoctorSection } from '../settings/DoctorSection';
import { FeaturesSection } from '../settings/FeaturesSection';
import { FeatureSettingsSection } from '../settings/FeatureSettingsSection';
import { LetterheadSection } from '../settings/LetterheadSection';
import { PrivacySection } from '../settings/PrivacySection';
import { SignInSection } from '../settings/SignInSection';
import { TeamSection } from '../settings/TeamSection';
import { YourNameSection } from '../settings/YourNameSection';
import { SECTIONS, type SettingsTab } from '../settings/types';
import { useSettings } from '../settings/useSettings';

export type { SettingsTab };

export interface SettingsPageProps {
  initialTab?: SettingsTab;
  onNavigate?: ((path: string) => void) | undefined;
  /** The clinic may keep the day on a computer, so the page for that is offered. */
  offlineUse?: boolean;
  /** Optional preloaded state for isolated SSR / unit tests. */
  initialState?: {
    settings: SettingsResponseDto;
    auditLogs?: AuditLogEntryDto[];
  };
  /** The same, for the features and plan section. */
  initialPlan?: OwnerDocksPlanDto | undefined;
}

export function SettingsPage({
  initialTab = 'letterhead',
  onNavigate,
  offlineUse = false,
  initialState,
  initialPlan,
}: SettingsPageProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const nav = useGlidingMark<HTMLElement>(tab);
  const [toast, setToast] = useState<string | null>(null);
  const offline = useOffline();
  const settings = useSettings({ initial: initialState?.settings, notify: setToast });
  const { form, loading, loadError, error } = settings;

  useEffect(() => {
    if (toast === null) return;
    const timer = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(timer);
  }, [toast]);

  const go = (path: string) => {
    if (onNavigate) {
      onNavigate(path);
      return;
    }
    window.history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  };

  const section = () => {
    // Features and plan loads by itself, so it does not wait for the settings form.
    if (tab === 'features') {
      return <FeaturesSection initialPlan={initialPlan} notify={setToast} onNavigate={go} />;
    }
    if (tab === 'feature-settings') {
      return <FeatureSettingsSection offline={offline} notify={setToast} />;
    }
    if (tab === 'sign-in') return <SignInSection notify={setToast} />;
    if (loading) return <SkeletonRows label="Loading settings" />;
    // Never show a form of defaults after a failed read: saving it would overwrite the clinic's.
    if (loadError) {
      return (
        <div className="flex flex-col items-start gap-3">
          <MessageLine tone="danger" lead={loadError} />
          <WordAction onClick={settings.retry}>Try again</WordAction>
        </div>
      );
    }
    switch (tab) {
      case 'letterhead':
        return <LetterheadSection settings={settings} />;
      case 'clinic':
        return <ClinicSection settings={settings} />;
      case 'doctor':
        return <DoctorSection settings={settings} />;
      case 'team':
        return <TeamSection settings={settings} notify={setToast} />;
      case 'you':
        return <YourNameSection settings={settings} notify={setToast} />;
      case 'consent':
        return <ConsentSection clinicName={form.clinicName} />;
      case 'audit':
        return <ActivitySection initialLogs={initialState?.auditLogs} />;
      case 'privacy':
        return <PrivacySection settings={settings} />;
    }
  };

  return (
    <>
      <OfflineMessage offline={offline} />
      <div className="flex min-w-0 flex-1 flex-col lg:flex-row">
        <nav
          ref={nav}
          aria-label="Settings sections"
          className="flex flex-wrap gap-x-4 bg-soma-wash px-3 py-3 lg:w-52 lg:shrink-0 lg:flex-col lg:flex-nowrap lg:py-5 print:hidden"
        >
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-current={tab === s.id ? 'page' : undefined}
              onClick={() => {
                settings.setError(null);
                setTab(s.id);
              }}
              className="min-h-[44px] px-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-soma-pen md:min-h-[40px]"
            >
              <span
                data-mark-of={s.id}
                className={cn(
                  'relative pb-1.5',
                  tab === s.id ? 'font-bold text-soma-ink' : 'text-soma-muted',
                )}
              >
                {s.label}
                {tab === s.id && <Mark />}
              </span>
            </button>
          ))}
          {offlineUse && (
            <WordAction
              className="px-3 text-left font-normal text-soma-muted"
              onClick={() => go('/offline-use')}
            >
              Work without internet
            </WordAction>
          )}
          <WordAction
            className="px-3"
            onClick={() => {
              void signOut()
                .catch(() => undefined)
                .finally(() => go('/login'));
            }}
          >
            Sign out
          </WordAction>
        </nav>
        <main className="flex min-w-0 flex-1 flex-col gap-4 p-5 md:px-6">
          {error ? <MessageLine tone="danger" lead={error} className="print:hidden" /> : null}
          {section()}
        </main>
      </div>
      {toast !== null ? (
        <MessageLine
          lead={toast}
          className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 bg-soma-band print:hidden"
        />
      ) : null}
    </>
  );
}
