import { useState } from 'react';
import { manifest } from '../manifest';
import { AmbientScribeRecorder } from './AmbientScribeRecorder';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Dev-only switches (stripped from production by `import.meta.env.DEV`), like `?docks=`. */
function devParam(name: string): string | null {
  const dev = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;
  if (!dev || typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get(name);
}

/**
 * Stand-alone host for the recorder until the consult workspace (T-022) mounts it in the
 * `consult.capture` slot. The encounter comes from `?encounter=<uuid>`.
 */
export default function AmbientScribePage() {
  const fromUrl =
    typeof window === 'undefined'
      ? null
      : new URLSearchParams(window.location.search).get('encounter');
  const [encounterId] = useState(fromUrl && UUID.test(fromUrl) ? fromUrl : null);
  const trimSilence = devParam('scribe_vad') !== 'off';
  return (
    <section data-dock-page="ambient-scribe" className="p-gutter-xl flex flex-col gap-gutter-md">
      <h1 className="font-headline text-headline-lg text-light-on-surface">{manifest.name}</h1>
      {encounterId ? (
        <AmbientScribeRecorder encounterId={encounterId} trimSilence={trimSilence} />
      ) : (
        <p className="font-body text-body-md text-light-on-surface-variant">
          Open a consultation to record it.
        </p>
      )}
    </section>
  );
}
