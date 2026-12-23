// State and actions for the Integrations tab. It lives above the tabs so drafts and messages
// survive a tab switch, and because every tab reads the loaded data.
import { useEffect, useState } from 'react';
import {
  disableAdminIntegration,
  getAdminIntegrations,
  saveAdminIntegration,
  testAdminIntegration,
  updateAdminDataMode,
  type AdminDataMode,
  type AdminIntegrationKind,
  type AdminIntegrationsResponse,
} from '../../lib/admin-api';
import { buildInitialDrafts, type CardDraft } from './integration-drafts';

export function useIntegrations(initialData?: AdminIntegrationsResponse) {
  const [data, setData] = useState<AdminIntegrationsResponse | null>(initialData ?? null);
  const [drafts, setDrafts] = useState<Record<AdminIntegrationKind, CardDraft> | null>(
    initialData ? buildInitialDrafts(initialData) : null,
  );
  const [loading, setLoading] = useState(!initialData);
  const [error, setError] = useState<string | null>(null);
  const [confirmReal, setConfirmReal] = useState(false);
  const [modeBusy, setModeBusy] = useState(false);
  const [cardBusy, setCardBusy] = useState<
    Partial<Record<AdminIntegrationKind, 'test' | 'save' | 'disable'>>
  >({});
  const [cardFeedback, setCardFeedback] = useState<
    Partial<Record<AdminIntegrationKind, { ok: boolean; message: string }>>
  >({});

  async function refresh(preserveDrafts = false) {
    if (!preserveDrafts) setLoading(true);
    setError(null);
    try {
      const res = await getAdminIntegrations();
      setData(res);
      if (!preserveDrafts) {
        setDrafts(buildInitialDrafts(res));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load integrations');
    } finally {
      if (!preserveDrafts) setLoading(false);
    }
  }

  useEffect(() => {
    if (!initialData) void refresh();
  }, [initialData]);

  function updateProviderSelection(kind: AdminIntegrationKind, providerId: string) {
    if (!data || !drafts) return;
    const existing = data.configs.find((c) => c.kind === kind);
    const def = data.catalog.find((p) => p.kind === kind && p.providerId === providerId);
    const settings: Record<string, string> = {};
    if (def) {
      for (const f of def.fields) {
        if (f.secret) continue;
        const savedVal =
          existing?.provider_id === providerId ? existing.settings[f.name] : undefined;
        settings[f.name] = typeof savedVal === 'string' ? savedVal : (f.defaultValue ?? '');
      }
    }
    setDrafts({
      ...drafts,
      [kind]: { providerId, settings, secrets: {} },
    });
    setCardFeedback((prev) => ({ ...prev, [kind]: undefined }));
  }

  function updateField(
    kind: AdminIntegrationKind,
    fieldName: string,
    value: string,
    secret: boolean,
  ) {
    if (!drafts) return;
    const cur = drafts[kind];
    setDrafts({
      ...drafts,
      [kind]: {
        ...cur,
        settings: secret ? cur.settings : { ...cur.settings, [fieldName]: value },
        secrets: secret ? { ...cur.secrets, [fieldName]: value } : cur.secrets,
      },
    });
  }

  async function onTestCard(kind: AdminIntegrationKind) {
    if (!drafts) return;
    const draft = drafts[kind];
    setCardBusy((prev) => ({ ...prev, [kind]: 'test' }));
    setCardFeedback((prev) => ({ ...prev, [kind]: undefined }));
    try {
      const res = await testAdminIntegration(kind, {
        provider_id: draft.providerId,
        settings: draft.settings,
        secrets: draft.secrets,
      });
      setCardFeedback((prev) => ({
        ...prev,
        [kind]: { ok: true, message: `${res.detail} (${res.latency_ms} ms)` },
      }));
      await refresh(true);
    } catch (err) {
      setCardFeedback((prev) => ({
        ...prev,
        [kind]: { ok: false, message: err instanceof Error ? err.message : 'Test failed' },
      }));
    } finally {
      setCardBusy((prev) => ({ ...prev, [kind]: undefined }));
    }
  }

  async function onSaveCard(kind: AdminIntegrationKind) {
    if (!drafts) return;
    const draft = drafts[kind];
    setCardBusy((prev) => ({ ...prev, [kind]: 'save' }));
    setCardFeedback((prev) => ({ ...prev, [kind]: undefined }));
    try {
      const res = await saveAdminIntegration(kind, {
        provider_id: draft.providerId,
        settings: draft.settings,
        secrets: draft.secrets,
      });
      setCardFeedback((prev) => ({
        ...prev,
        [kind]: {
          ok: true,
          message: `Saved ${res.config.provider_id} (v${res.config.version})`,
        },
      }));
      await refresh();
    } catch (err) {
      setCardFeedback((prev) => ({
        ...prev,
        [kind]: { ok: false, message: err instanceof Error ? err.message : 'Save failed' },
      }));
    } finally {
      setCardBusy((prev) => ({ ...prev, [kind]: undefined }));
    }
  }

  async function onDisableCard(kind: AdminIntegrationKind) {
    setCardBusy((prev) => ({ ...prev, [kind]: 'disable' }));
    setCardFeedback((prev) => ({ ...prev, [kind]: undefined }));
    try {
      await disableAdminIntegration(kind);
      setCardFeedback((prev) => ({
        ...prev,
        [kind]: { ok: true, message: 'Disabled (using default fallback)' },
      }));
      await refresh();
    } catch (err) {
      setCardFeedback((prev) => ({
        ...prev,
        [kind]: { ok: false, message: err instanceof Error ? err.message : 'Disable failed' },
      }));
    } finally {
      setCardBusy((prev) => ({ ...prev, [kind]: undefined }));
    }
  }

  async function onSwitchMode(nextMode: AdminDataMode) {
    setModeBusy(true);
    setError(null);
    try {
      await updateAdminDataMode({
        data_mode: nextMode,
        confirm_pilot_and_consent: nextMode === 'real' ? confirmReal : false,
      });
      setConfirmReal(false);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to switch data mode');
    } finally {
      setModeBusy(false);
    }
  }

  return {
    data,
    drafts,
    loading,
    error,
    confirmReal,
    setConfirmReal,
    modeBusy,
    cardBusy,
    cardFeedback,
    updateProviderSelection,
    updateField,
    onTestCard,
    onSaveCard,
    onDisableCard,
    onSwitchMode,
  };
}

export type IntegrationsState = ReturnType<typeof useIntegrations>;
