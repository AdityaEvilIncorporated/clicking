import { Field, FilledButton, MessageLine, SelectField, WordAction } from '@clinic-os/ui';
import { TextArea } from '../../components/bits';
import type {
  AdminIntegrationKind,
  AdminIntegrationsResponse,
  AdminProviderConfig,
  AdminProviderDescriptor,
} from '../../lib/admin-api';
import { KIND_META, type CardDraft } from './integration-drafts';
import type { IntegrationsState } from './use-integrations';

const SOURCE_WORDS: Record<string, string> = {
  config: 'set here',
  env: 'from the server settings',
  default: 'the default',
};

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
      className="flex flex-col gap-3 bg-soma-wash p-4"
    >
      <div>
        <h3 className="text-soma-h2 font-semibold">{meta.title}</h3>
        <p className="text-soma-muted">{meta.subtitle}</p>
        {resolved && (
          <p data-testid={`resolved-badge-${kind}`} className="text-soma-sm">
            In use now: {resolved.provider_id} ({SOURCE_WORDS[resolved.source] ?? resolved.source})
          </p>
        )}
      </div>

      <div>
        <SelectField
          id={`provider-${kind}`}
          label="Provider"
          value={draft.providerId}
          onChange={(e) => updateProviderSelection(kind, e.target.value)}
        >
          {providers.map((p) => (
            <option
              key={p.providerId}
              value={p.providerId}
              disabled={data.data_mode === 'real' && !p.allowedInRealMode}
            >
              {p.label}
              {!p.allowedInRealMode ? ' (test data only)' : ''}
            </option>
          ))}
        </SelectField>
        {selectedDef && <p className="text-soma-sm text-soma-muted">{selectedDef.description}</p>}
      </div>

      {selectedDef?.fields.map((field) => {
        const fieldId = `field-${kind}-${field.name}`;
        const hint =
          field.secret && existing?.provider_id === draft.providerId
            ? existing.secret_hints[field.name]
            : undefined;
        const val = field.secret
          ? (draft.secrets[field.name] ?? '')
          : (draft.settings[field.name] ?? field.defaultValue ?? '');
        const placeholder = hint ? `Leave blank to keep existing (${hint})` : field.placeholder;

        return (
          <div key={field.name}>
            {field.type === 'select' && field.options ? (
              <SelectField
                id={fieldId}
                label={field.label}
                value={val}
                onChange={(e) => updateField(kind, field.name, e.target.value, false)}
              >
                {field.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </SelectField>
            ) : field.type === 'textarea' ? (
              <TextArea
                label={field.label}
                value={val}
                placeholder={placeholder}
                onChange={(e) => updateField(kind, field.name, e.target.value, field.secret)}
              />
            ) : (
              <Field
                id={fieldId}
                label={field.label}
                type={field.secret ? 'password' : 'text'}
                autoComplete="off"
                value={val}
                placeholder={placeholder}
                onChange={(e) => updateField(kind, field.name, e.target.value, field.secret)}
              />
            )}
            {hint && (
              <span data-testid={`secret-hint-${kind}-${field.name}`} className="text-soma-sm">
                {`set · ${hint}`}
              </span>
            )}
            {field.helpText && <p className="text-soma-sm text-soma-muted">{field.helpText}</p>}
          </div>
        );
      })}

      {feedback && (
        <MessageLine
          tone={feedback.ok ? 'info' : 'danger'}
          lead={feedback.ok ? 'Done.' : 'Did not work.'}
        >
          {feedback.message}
        </MessageLine>
      )}

      <div className="flex flex-wrap items-center justify-end gap-6">
        <WordAction
          className="mr-auto"
          disabled={Boolean(busy)}
          busy={busy === 'test'}
          busyLabel="Testing"
          onClick={() => void onTestCard(kind)}
        >
          Test Connection
        </WordAction>
        {existing?.enabled && (
          <WordAction
            disabled={Boolean(busy)}
            busy={busy === 'disable'}
            busyLabel="Disabling"
            onClick={() => void onDisableCard(kind)}
          >
            Disable
          </WordAction>
        )}
        <FilledButton
          disabled={Boolean(busy)}
          busy={busy === 'save'}
          busyLabel="Saving"
          onClick={() => void onSaveCard(kind)}
        >
          Save
        </FilledButton>
      </div>
    </article>
  );
}
