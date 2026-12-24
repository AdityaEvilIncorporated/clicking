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
 * Stand-alone page for the recorder. Clinics use it inside the consultation (`consult.capture`). The encounter comes from `?encounter=<uuid>`.
 */
export default function AmbientScribePage() {
  const fromUrl =
    typeof window === 'undefined'
      ? null
      : new URLSearchParams(window.location.search).get('encounter');
  const [encounterId] = useState(fromUrl && UUID.test(fromUrl) ? fromUrl : null);
  const trimSilence = devParam('scribe_vad') !== 'off';
  return (
    <section
      data-dock-page="ambient-scribe"
      className="flex flex-col gap-4 bg-white p-6 font-soma text-soma-ink"
    >
      <h1 className="font-soma-head text-soma-title">{manifest.name}</h1>
      {encounterId ? (
        <AmbientScribeRecorder encounterId={encounterId} trimSilence={trimSilence} />
      ) : (
        <p className="text-soma-md text-soma-muted">Open a consultation to record it.</p>
      )}
    </section>
  );
}
