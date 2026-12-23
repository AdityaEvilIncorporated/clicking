import { cn } from '@clinic-os/ui';
import { Lock } from 'lucide-react';
import type {
  AdminIntegrationKind,
  AdminIntegrationsResponse,
  AdminProviderConfig,
  AdminProviderDescriptor,
} from '../../lib/admin-api';
import { KIND_META, type CardDraft } from './integration-drafts';
import type { IntegrationsState } from './use-integrations';

export interface IntegrationCardProps {
  kind: AdminIntegrationKind;
  data: AdminIntegrationsResponse;
  drafts: Record<AdminIntegrationKind, CardDraft>;
  integrations: IntegrationsState;
}

export function IntegrationCard({ kind, data, drafts, integrations }: IntegrationCardProps) {
  const {
    cardBusy,
    cardFeedback,
    updateProviderSelection,
    updateField,
    onTestCard,
    onSaveCard,
    onDisableCard,
  } = integrations;
  const meta = KIND_META[kind];
  const Icon = meta.icon;
  const providers: AdminProviderDescriptor[] = data.catalog.filter((p) => p.kind === kind);
  const draft = drafts[kind];
  const existing: AdminProviderConfig | undefined = data.configs.find((c) => c.kind === kind);
  const selectedDef = providers.find((p) => p.providerId === draft.providerId);
  const resolved = data.resolved[kind];
  const busy = cardBusy[kind];
  const feedback = cardFeedback[kind];

  return (
    <article
      data-testid={`integration-card-${kind}`}
      className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg shadow-card flex flex-col gap-gutter-md"
    >
      <div className="flex items-start justify-between gap-gutter-sm">
        <div className="flex items-start gap-gutter-sm">
          <div className="w-9 h-9 rounded-lg bg-light-surface-container flex items-center justify-center text-clinical-teal shrink-0">
            <Icon className="w-4 h-4" aria-hidden="true" />
          </div>
          <div>
            <h3 className="font-title text-title-md text-light-on-surface">{meta.title}</h3>
            <p className="font-body text-body-sm text-light-on-surface-variant">{meta.subtitle}</p>
          </div>
        </div>

        {resolved && (
          <span
            data-testid={`resolved-badge-${kind}`}
            className={cn(
              'px-gutter-sm py-0.5 rounded-full font-mono text-mono-sm shrink-0',
              resolved.source === 'config'
                ? 'bg-safety-green-bg text-on-safety-green-bg'
                : resolved.source === 'env'
                  ? 'bg-ai-indigo-soft text-ai-indigo'
                  : 'bg-light-surface-container text-light-on-surface-variant',
            )}
          >
            {resolved.provider_id} · {resolved.source}
          </span>
        )}
      </div>

      {/* Provider select */}
      <div className="flex flex-col gap-gutter-xs">
        <label
          htmlFor={`provider-${kind}`}
          className="font-label text-label-sm text-light-on-surface"
        >
          Provider
        </label>
        <select
          id={`provider-${kind}`}
          value={draft.providerId}
          onChange={(e) => updateProviderSelection(kind, e.target.value)}
          className="min-h-[40px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-md text-light-on-surface"
        >
          {providers.map((p) => (
            <option
              key={p.providerId}
              value={p.providerId}
              disabled={data.data_mode === 'real' && !p.allowedInRealMode}
            >
              {p.label}
              {!p.allowedInRealMode ? ' (Synthetic only)' : ''}
            </option>
          ))}
        </select>
        {selectedDef && (
          <p className="font-body text-body-sm text-light-on-surface-variant">
            {selectedDef.description}
          </p>
        )}
      </div>

      {/* Schema-generated fields */}
      {selectedDef && selectedDef.fields.length > 0 && (
        <div className="flex flex-col gap-gutter-sm">
          {selectedDef.fields.map((field) => {
            const fieldId = `field-${kind}-${field.name}`;
            const hint =
              field.secret && existing?.provider_id === draft.providerId
                ? existing.secret_hints[field.name]
                : undefined;
            const val = field.secret
              ? (draft.secrets[field.name] ?? '')
              : (draft.settings[field.name] ?? field.defaultValue ?? '');

            return (
              <div key={field.name} className="flex flex-col gap-gutter-xs">
                <div className="flex items-center justify-between gap-gutter-xs">
                  <label
                    htmlFor={fieldId}
                    className="font-label text-label-sm text-light-on-surface flex items-center gap-gutter-xs"
                  >
                    {field.secret && (
                      <Lock className="w-3.5 h-3.5 text-light-outline" aria-hidden="true" />
                    )}
                    <span>{field.label}</span>
                  </label>
                  {hint && (
                    <span
                      data-testid={`secret-hint-${kind}-${field.name}`}
                      className="font-mono text-mono-sm text-safety-green"
                    >
                      {`set · ${hint}`}
                    </span>
                  )}
                </div>

                {field.type === 'select' && field.options ? (
                  <select
                    id={fieldId}
                    value={val}
                    onChange={(e) => updateField(kind, field.name, e.target.value, false)}
                    className="min-h-[40px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-md text-light-on-surface"
                  >
                    {field.options.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                ) : field.type === 'textarea' ? (
                  <textarea
                    id={fieldId}
                    rows={3}
                    value={val}
                    onChange={(e) => updateField(kind, field.name, e.target.value, field.secret)}
                    placeholder={
                      hint ? `Leave blank to keep existing (${hint})` : field.placeholder
                    }
                    className="p-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-mono text-mono-sm text-light-on-surface"
                  />
                ) : (
                  <input
                    id={fieldId}
                    type={field.secret ? 'password' : 'text'}
                    autoComplete="off"
                    value={val}
                    onChange={(e) => updateField(kind, field.name, e.target.value, field.secret)}
                    placeholder={
                      hint ? `Leave blank to keep existing (${hint})` : field.placeholder
                    }
                    className="min-h-[40px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-md text-light-on-surface"
                  />
                )}

                {field.helpText && (
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    {field.helpText}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {feedback && (
        <div
          role={feedback.ok ? 'status' : 'alert'}
          className={cn(
            'px-gutter-sm py-gutter-xs rounded-lg font-body text-body-sm',
            feedback.ok
              ? 'bg-safety-green-bg text-on-safety-green-bg'
              : 'bg-safety-red-bg text-on-safety-red-bg',
          )}
        >
          {feedback.message}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-gutter-sm pt-gutter-xs border-t border-light-outline-variant mt-auto">
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => void onTestCard(kind)}
          className="min-h-[40px] px-gutter-md rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:bg-light-surface-container-low disabled:opacity-50"
        >
          {busy === 'test' ? 'Testing…' : 'Test Connection'}
        </button>

        <div className="flex items-center gap-gutter-xs">
          {existing?.enabled && (
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => void onDisableCard(kind)}
              className="min-h-[40px] px-gutter-md rounded-lg border border-safety-red/40 text-safety-red font-label text-label-sm hover:bg-safety-red-bg/40 disabled:opacity-50"
            >
              {busy === 'disable' ? 'Disabling…' : 'Disable'}
            </button>
          )}
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() => void onSaveCard(kind)}
            className="min-h-[40px] px-gutter-md rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm disabled:opacity-50 transition-colors duration-state-change"
          >
            {busy === 'save' ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </article>
  );
}
