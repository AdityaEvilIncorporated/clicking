import type { ConsultSlotProps } from '@clinic-os/dock-sdk/react';
import { AmbientScribeRecorder } from './AmbientScribeRecorder';

/** Dev-only switch (stripped from production by `import.meta.env.DEV`), like `?docks=`. */
function vadOff(): boolean {
  const dev = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;
  if (!dev || typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('scribe_vad') === 'off';
}

/**
 * The recorder inside the consult workspace (T-022, slot `consult.capture`). The host passes the
 * encounter and takes the draft; this dock never touches the prescription itself.
 */
export default function ConsultCaptureSlot({ encounterId, onDraft, onFallback }: ConsultSlotProps) {
  return (
    <div data-slot="consult.capture">
      <AmbientScribeRecorder
        encounterId={encounterId}
        trimSilence={!vadOff()}
        onDraft={onDraft}
        {...(onFallback ? { onFallback } : {})}
      />
    </div>
  );
}
