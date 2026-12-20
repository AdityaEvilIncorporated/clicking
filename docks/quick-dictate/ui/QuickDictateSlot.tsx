import { QuickDictateButton, type QuickDictateButtonProps } from './QuickDictateButton';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function encounterFromQuery(): string | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get('encounter');
  return raw && UUID_RE.test(raw) ? raw : null;
}

/**
 * Fill for the `consult.dictate` UI slot (T-023).
 * Works cleanly with zero props (before T-022 passes encounter props into DockSlot) as well as
 * with explicit `QuickDictateButtonProps`.
 */
export default function QuickDictateSlot(props: QuickDictateButtonProps = {}) {
  const resolvedEncounterId = props.encounterId ?? encounterFromQuery();
  return (
    <div data-quick-dictate-slot="">
      <QuickDictateButton {...props} encounterId={resolvedEncounterId} />
    </div>
  );
}
