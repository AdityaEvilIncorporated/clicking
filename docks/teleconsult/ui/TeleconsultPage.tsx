import { NotBuiltPage } from '@clinic-os/ui';
import { manifest } from '../manifest';

export default function TeleconsultPage() {
  return (
    <NotBuiltPage
      dock={manifest.id}
      name="Video consultation"
      description="See a patient by video in the browser, and send the prescription afterwards."
    />
  );
}
