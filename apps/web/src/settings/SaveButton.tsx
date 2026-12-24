import { FilledButton } from '@clinic-os/ui';
import type { Settings } from './useSettings';

export function SaveButton({ settings }: { settings: Settings }) {
  return (
    <FilledButton
      busy={settings.saving}
      busyLabel="Saving"
      disabled={!settings.canEdit}
      onClick={settings.save}
    >
      Save
    </FilledButton>
  );
}
