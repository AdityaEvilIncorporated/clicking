import { IndianRupee } from 'lucide-react';
import { ClinicPaymentsPage } from '../pages/payments/ClinicPaymentsPage';
import { PaymentsPage } from '../pages/payments/PaymentsPage';
import type { AdminSection } from './types';

export const paymentsSection: AdminSection = {
  key: 'payments',
  label: 'Payments',
  path: '/payments',
  icon: IndianRupee,
  levels: ['super_admin'],
  render: ({ pathname, navigate }) => {
    const clinicId = pathname.split('/')[2];
    return clinicId ? (
      <ClinicPaymentsPage key={clinicId} clinicId={clinicId} onBack={() => navigate('/payments')} />
    ) : (
      <PaymentsPage onOpen={(id) => navigate(`/payments/${id}`)} />
    );
  },
};
