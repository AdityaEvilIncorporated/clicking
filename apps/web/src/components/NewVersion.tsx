import { MessageLine, WordAction } from '@clinic-os/ui';
import { useSyncExternalStore } from 'react';
import { newVersionReady, openNewVersion, subscribeNewVersion } from '../lib/app-files';

/** On a computer that keeps the app's files, a new version waits for the person (T-170). */
export function NewVersion() {
  const ready = useSyncExternalStore(subscribeNewVersion, newVersionReady, () => false);
  if (!ready) return null;
  return (
    <MessageLine lead="A new version of Soma is ready." className="print:hidden">
      Finish what you are typing first.{' '}
      <WordAction onClick={() => void openNewVersion()}>Open it now</WordAction>
    </MessageLine>
  );
}
