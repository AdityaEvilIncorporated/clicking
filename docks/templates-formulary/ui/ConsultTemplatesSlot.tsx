import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import type { RxDraft } from '@clinic-os/schemas';
import { FileText, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { formatTemplateSummary, type TemplateRecord } from '../api/schemas';
import { applyTemplate, listTemplates } from './api-client';

export interface ConsultTemplateAppliedMeta {
  templateId: string;
  templateName: string;
  useCount: number;
}

/**
 * Lazy-loaded UI slot for `consult.templates`.
 * Mount with `<DockSlot name="consult.templates" props={{ onApplyTemplate, onError }} />`.
 * Applying a template returns an `RxDraft` with unspecified doses kept strictly `null`.
 */
export default function ConsultTemplatesSlot(props: DockSlotProps = {}) {
  const onApplyTemplate =
    typeof props.onApplyTemplate === 'function'
      ? (props.onApplyTemplate as (draft: RxDraft, meta: ConsultTemplateAppliedMeta) => void)
      : undefined;
  const onError =
    typeof props.onError === 'function' ? (props.onError as (code: string) => void) : undefined;
  const fetcher =
    typeof props.fetcher === 'function' ? (props.fetcher as typeof fetch) : undefined;
  const disabled = props.disabled === true;

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [templates, setTemplates] = useState<TemplateRecord[]>([]);
  const [error, setError] = useState<string | null>(null);

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listTemplates({}, fetcher);
      setTemplates(res.templates);
    } catch {
      setError('Could not load templates.');
      onError?.('load_failed');
    } finally {
      setLoading(false);
    }
  }, [fetcher, onError]);

  useEffect(() => {
    if (!open) return;
    void loadTemplates();
  }, [open, loadTemplates]);

  const handleApply = async (id: string) => {
    setApplyingId(id);
    setError(null);
    try {
      const res = await applyTemplate(id, fetcher);
      setTemplates((prev) =>
        prev.map((t) => (t.id === res.template_id ? { ...t, use_count: res.use_count } : t)),
      );
      onApplyTemplate?.(res.draft, {
        templateId: res.template_id,
        templateName: res.template_name,
        useCount: res.use_count,
      });
      setOpen(false);
    } catch {
      setError('Could not apply template.');
      onError?.('apply_failed');
    } finally {
      setApplyingId(null);
    }
  };

  return (
    <div data-consult-templates-slot="" className="relative inline-block">
      <button
        type="button"
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => setOpen((prev) => !prev)}
        className="min-h-[36px] px-gutter-md rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-label text-label-sm hover:bg-light-surface-container inline-flex items-center gap-gutter-xs disabled:opacity-50"
      >
        <FileText className="w-4 h-4 text-light-primary" aria-hidden="true" />
        Templates
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Apply Rx template"
          className="absolute right-0 mt-1.5 z-40 w-80 max-h-80 overflow-hidden rounded-lg border border-light-outline-variant bg-light-surface shadow-lg flex flex-col"
        >
          <div className="px-gutter-md py-gutter-sm border-b border-light-outline-variant flex items-center justify-between">
            <span className="font-label text-label-sm text-light-on-surface">
              Quick-apply protocol
            </span>
            <button
              type="button"
              aria-label="Close templates picker"
              onClick={() => setOpen(false)}
              className="p-0.5 rounded text-light-outline hover:text-light-on-surface"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
          {error && (
            <div
              role="alert"
              className="px-gutter-md py-gutter-xs bg-safety-red-bg text-on-safety-red-bg text-body-sm"
            >
              {error}
            </div>
          )}
          <div className="overflow-y-auto divide-y divide-light-outline-variant">
            {loading ? (
              <p className="p-gutter-md text-body-sm text-light-on-surface-variant">Loading…</p>
            ) : templates.length === 0 ? (
              <p className="p-gutter-md text-body-sm text-light-on-surface-variant">
                No templates saved yet.
              </p>
            ) : (
              templates.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  disabled={applyingId === tpl.id}
                  onClick={() => void handleApply(tpl.id)}
                  className="w-full text-left px-gutter-md py-gutter-sm hover:bg-light-surface-container-low disabled:opacity-50 transition-colors duration-state-change"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-label text-label-sm text-light-on-surface truncate">
                      {tpl.name}
                    </span>
                    <span className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums shrink-0">
                      {`${tpl.use_count}×`}
                    </span>
                  </div>
                  <p className="font-body text-body-sm text-light-on-surface-variant truncate mt-0.5">
                    {formatTemplateSummary(tpl)}
                  </p>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
