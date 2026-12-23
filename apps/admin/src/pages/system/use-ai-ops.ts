// AI eval metrics and health counts. Shared by the AI Operations and System Health tabs, and
// loaded the first time either one opens.
import { useEffect, useState } from 'react';
import { getAdminSystemAiOps, type AdminAiOpsResponse } from '../../lib/admin-api';

export function useAiOps(active: boolean, initialAiOps?: AdminAiOpsResponse) {
  const [aiOps, setAiOps] = useState<AdminAiOpsResponse | null>(initialAiOps ?? null);
  const [aiOpsLoading, setAiOpsLoading] = useState(false);
  const [aiOpsError, setAiOpsError] = useState<string | null>(null);
  const [aiOpsAttempted, setAiOpsAttempted] = useState(Boolean(initialAiOps));

  async function loadAiOps() {
    setAiOpsLoading(true);
    setAiOpsError(null);
    setAiOpsAttempted(true);
    try {
      const res = await getAdminSystemAiOps();
      setAiOps(res);
    } catch (err) {
      setAiOpsError(err instanceof Error ? err.message : 'Unable to load AI eval metrics');
    } finally {
      setAiOpsLoading(false);
    }
  }

  useEffect(() => {
    if (active && !aiOpsAttempted && !aiOpsLoading) {
      void loadAiOps();
    }
  }, [active, aiOpsAttempted, aiOpsLoading]);

  return { aiOps, aiOpsLoading, aiOpsError, loadAiOps };
}

export type AiOpsState = ReturnType<typeof useAiOps>;
