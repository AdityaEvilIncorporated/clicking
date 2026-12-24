import { Building2 } from 'lucide-react';
import { ClinicDetailPage } from '../pages/clinic-detail/ClinicDetailPage';
import { ClinicsDirectoryPage } from '../pages/clinics/ClinicsDirectoryPage';
import type { AdminSection } from './types';

export const clinicsSection: AdminSection = {
  key: 'clinics',
  label: 'Clinics',
  path: '/clinics',
  icon: Building2,
  levels: ['super_admin', 'support'],
  render: ({ pathname, initial, navigate, onboardOpen }) => {
    const clinicId = pathname.match(/^\/clinics\/([^/]+)$/)?.[1];
    if (clinicId) {
      return (
        <ClinicDetailPage
          clinicId={clinicId}
          {...(initial.initialClinicDetail ? { initialDetail: initial.initialClinicDetail } : {})}
          onNavigate={navigate}
        />
      );
    }
    return (
      <ClinicsDirectoryPage
        {...(initial.initialClinics ? { initialClinics: initial.initialClinics } : {})}
        {...(initial.initialOverview?.plans ? { plans: initial.initialOverview.plans } : {})}
        initialOnboardOpen={onboardOpen}
        onNavigate={navigate}
      />
    );
  },
};
