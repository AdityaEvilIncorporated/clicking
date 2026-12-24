import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import type { RxDraft } from '@clinic-os/schemas';
import { MessageLine, PAGE_ROWS, SkeletonRows, useShowMore, WordAction } from '@clinic-os/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatTemplateSummary, type TemplateRecord } from '../api/schemas';
import { applyTemplate, listTemplates } from './api-client';

export interface ConsultTemplateAppliedMeta {
  templateId: string;
  templateName: string;
  useCount: number;
}

type OnApply = (draft: RxDraft, meta: ConsultTemplateAppliedMeta) => void;

/**
 * `consult.templates`: the clinic's saved templates, as words inside the consultation's Templates
 * panel. Mount with `<DockSlot name="consult.templates" props={{ onApplyTemplate }} />`.
 * Applying one hands over an `RxDraft` in which every dose the template leaves open stays `null`.
 */
export default function ConsultTemplatesSlot(props: DockSlotProps = {}) {
  const fetcher = typeof props.fetcher === 'function' ? (props.fetcher as typeof fetch) : undefined;
  const [templates, setTemplates] = useState<TemplateRecord[] | null>(null);
  const [failed, setFailed] = useState<'load' | 'apply' | null>(null);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const { shown, hasMore, showMore } = useShowMore(templates ?? []);

  // The host's newest callback, so what the doctor typed while the template loaded is kept. None
  // after this closes: a late answer must not change the prescription.
  const onApply = useRef<OnApply | null>(null);
  useEffect(() => {
    onApply.current =
      typeof props.onApplyTemplate === 'function' ? (props.onApplyTemplate as OnApply) : null;
  });
  useEffect(
    () => () => {
      onApply.current = null;
    },
    [],
  );

  const load = useCallback(async () => {
    setFailed(null);
    try {
      setTemplates((await listTemplates({}, fetcher)).templates);
    } catch {
      setFailed('load');
    }
  }, [fetcher]);
  useEffect(() => void load(), [load]);

  const apply = async (id: string) => {
    setApplyingId(id);
    setFailed(null);
    try {
      const res = await applyTemplate(id, fetcher);
      onApply.current?.(res.draft, {
        templateId: res.template_id,
        templateName: res.template_name,
        useCount: res.use_count,
      });
    } catch {
      setFailed('apply');
    } finally {
      setApplyingId(null);
    }
  };

  return (
    <div data-consult-templates-slot="" className="flex flex-col gap-1">
      <h3 className="text-soma-sm text-soma-muted">Your saved templates</h3>
      {failed === 'apply' && (
        <MessageLine tone="danger" lead="The template was not added. Try again." />
      )}
      {failed === 'load' ? (
        <MessageLine tone="danger" lead="Your templates could not be loaded.">
          <WordAction onClick={() => void load()}>Try again</WordAction>
        </MessageLine>
      ) : !templates ? (
        <SkeletonRows rows={2} label="Loading templates" />
      ) : templates.length === 0 ? (
        <p>None saved yet.</p>
      ) : (
        <ul className="grid gap-x-8 sm:grid-cols-2">
          {shown.map((t) => (
            <li key={t.id} className="min-w-0 py-1">
              <WordAction
                className="!whitespace-normal text-left"
                disabled={applyingId !== null}
                onClick={() => void apply(t.id)}
              >
                {t.name}
              </WordAction>
              <p className="text-soma-sm text-soma-muted">{formatTemplateSummary(t)}</p>
            </li>
          ))}
        </ul>
      )}
      {hasMore && <WordAction onClick={showMore}>Show {PAGE_ROWS} more</WordAction>}
    </div>
  );
}
