import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { RxDraftSchema, type RxDraft } from '@clinic-os/schemas';
import { QuickDictateButton, type QuickDictateMergedEvent } from './QuickDictateButton';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function encounterFromQuery(): string | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get('encounter');
  return raw && UUID_RE.test(raw) ? raw : null;
}

/**
 * Fill for the `consult.dictate` UI slot (T-023).
 * Accepts `<DockSlot name="consult.dictate" props={{ encounterId, currentDraft, onMergedDraft, onDraft }} />`
 * and also works with zero props (reading `?encounter=` when opened standalone).
 */
export default function QuickDictateSlot(props: DockSlotProps = {}) {
  const encounterId =
    typeof props.encounterId === 'string' && props.encounterId.trim() !== ''
      ? props.encounterId
      : encounterFromQuery();

  const parsedCurrent =
    props.currentDraft !== undefined ? RxDraftSchema.safeParse(props.currentDraft) : null;
  const currentDraft: RxDraft | undefined = parsedCurrent?.success ? parsedCurrent.data : undefined;

  const onMergedDraft =
    typeof props.onMergedDraft === 'function'
      ? (props.onMergedDraft as (ev: QuickDictateMergedEvent) => void)
      : undefined;
  const onDraft =
    typeof props.onDraft === 'function' ? (props.onDraft as (draft: unknown) => void) : undefined;
  const onError =
    typeof props.onError === 'function' ? (props.onError as (code: string) => void) : undefined;
  const onPhase =
    typeof props.onPhase === 'function'
      ? (props.onPhase as (phase: 'idle' | 'recording' | 'writing') => void)
      : undefined;
  const maxSeconds = typeof props.maxSeconds === 'number' ? props.maxSeconds : undefined;
  const disabled = typeof props.disabled === 'boolean' ? props.disabled : undefined;
  const fetcher = typeof props.fetcher === 'function' ? (props.fetcher as typeof fetch) : undefined;

  const handleMerged = (ev: QuickDictateMergedEvent) => {
    if (onMergedDraft) {
      onMergedDraft(ev);
    } else if (onDraft) {
      onDraft(ev.draft);
    }
  };

  return (
    <div data-quick-dictate-slot="">
      <QuickDictateButton
        encounterId={encounterId}
        {...(currentDraft ? { currentDraft } : {})}
        onMergedDraft={handleMerged}
        {...(onError ? { onError } : {})}
        {...(onPhase ? { onPhase } : {})}
        {...(maxSeconds !== undefined ? { maxSeconds } : {})}
        {...(disabled !== undefined ? { disabled } : {})}
        {...(fetcher ? { fetcher } : {})}
      />
    </div>
  );
}
