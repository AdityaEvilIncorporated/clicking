import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { AmbientScribeRecorder, type RecorderPhase } from './AmbientScribeRecorder';
import type { FallbackReason } from './capture/controller';
import type { ScribeTransport } from './capture/transport';

/** Dev-only switch (stripped from production by `import.meta.env.DEV`), matching AmbientScribePage. */
function devVadDefault(): boolean {
  const dev = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;
  if (!dev || typeof window === 'undefined') return true;
  return new URLSearchParams(window.location.search).get('scribe_vad') !== 'off';
}

/**
 * Slot fill for `consult.capture` in the doctor consultation workspace (T-022).
 * Renders nothing if no encounter id is available yet.
 */
export default function AmbientScribeSlot(props: DockSlotProps) {
  const encounterId = typeof props.encounterId === 'string' ? props.encounterId : '';
  if (!encounterId) return null;
  const trimSilence = typeof props.trimSilence === 'boolean' ? props.trimSilence : devVadDefault();
  const onDraft =
    typeof props.onDraft === 'function' ? (props.onDraft as (draft: unknown) => void) : undefined;
  const onFallback =
    typeof props.onFallback === 'function'
      ? (props.onFallback as (reason: FallbackReason) => void)
      : undefined;
  const onPhase =
    typeof props.onPhase === 'function'
      ? (props.onPhase as (phase: RecorderPhase) => void)
      : undefined;
  const transport = props.transport as ScribeTransport | undefined;

  return (
    <AmbientScribeRecorder
      encounterId={encounterId}
      trimSilence={trimSilence}
      {...(onDraft ? { onDraft } : {})}
      {...(onFallback ? { onFallback } : {})}
      {...(onPhase ? { onPhase } : {})}
      {...(transport ? { transport } : {})}
    />
  );
}
