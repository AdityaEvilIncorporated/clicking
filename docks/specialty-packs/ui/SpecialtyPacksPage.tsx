import { NotBuiltPage } from '@clinic-os/ui';
import { manifest } from '../manifest';

export default function SpecialtyPacksPage() {
  return (
    <NotBuiltPage
      dock={manifest.id}
      name="Specialty packs"
      description="Templates for children’s, skin, dental and women’s health clinics."
    />
  );
}
