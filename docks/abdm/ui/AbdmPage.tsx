import { NotBuiltPage } from '@clinic-os/ui';
import { manifest } from '../manifest';

export default function AbdmPage() {
  return (
    <NotBuiltPage
      dock={manifest.id}
      name="ABHA"
      description="Look up a patient’s ABHA number and link their records with consent."
    />
  );
}
