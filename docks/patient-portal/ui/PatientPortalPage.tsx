import { NotBuiltPage } from '@clinic-os/ui';
import { manifest } from '../manifest';

export default function PatientPortalPage() {
  return (
    <NotBuiltPage
      dock={manifest.id}
      name="Patient portal"
      description="One page where a patient finds past visits, lab reports and prescriptions."
    />
  );
}
