// Checks that must all pass before the platform may switch to real patient data (D-031).
import { withUser } from '@clinic-os/db/client';
import { platformAuditEvents, providerConfigs, scribeEvalRuns } from '@clinic-os/db/schema';
import { findProviderDefinition } from '@clinic-os/station/integrations';
import { desc, eq } from 'drizzle-orm';

export async function computeRealModeEligibility(
  tx: Parameters<Parameters<typeof withUser>[2]>[0],
  configs: Array<typeof providerConfigs.$inferSelect>,
) {
  const aiCfg = configs.find((cfg) => cfg.kind === 'ai' && cfg.enabled);
  const aiDef = aiCfg ? findProviderDefinition('ai', aiCfg.provider_id) : undefined;
  const indiaAiConfigured = Boolean(aiCfg && aiDef?.allowedInRealMode);

  let indiaAiTested = false;
  if (indiaAiConfigured && aiCfg) {
    const [testEv] = await tx
      .select()
      .from(platformAuditEvents)
      .where(eq(platformAuditEvents.action, 'integration.tested'))
      .orderBy(desc(platformAuditEvents.created_at), desc(platformAuditEvents.id))
      .limit(20);
    // Look for a passing test event for this provider recorded at or after last config save.
    const recentTests = await tx
      .select()
      .from(platformAuditEvents)
      .where(eq(platformAuditEvents.action, 'integration.tested'))
      .orderBy(desc(platformAuditEvents.created_at), desc(platformAuditEvents.id))
      .limit(25);
    void testEv;
    indiaAiTested = recentTests.some(
      (ev) =>
        ev.target === `ai:${aiCfg.provider_id}` &&
        ev.metadata?.ok === true &&
        Date.parse(ev.created_at) >= Date.parse(aiCfg.updated_at),
    );
  }

  const evalRows = await tx
    .select()
    .from(scribeEvalRuns)
    .orderBy(desc(scribeEvalRuns.recorded_at), desc(scribeEvalRuns.id))
    .limit(50);

  const passingEval = evalRows.some((r) => {
    const denom = 2 * r.tp + r.fp + r.fn;
    const f1 = denom === 0 ? 1 : (2 * r.tp) / denom;
    return (
      r.dataset === 'owner_clips' &&
      (r.provider === 'vertex' || r.provider === 'azure_bedrock') &&
      r.ai_mode === 'vertex_mumbai' &&
      r.hallucinated_rows === 0 &&
      Boolean(r.report_sha256 && /^[0-9a-f]{64}$/.test(r.report_sha256)) &&
      f1 >= 0.92
    );
  });

  const syntheticEnabled = configs
    .filter((cfg) => cfg.enabled)
    .filter((cfg) => !findProviderDefinition(cfg.kind, cfg.provider_id)?.allowedInRealMode)
    .map((cfg) => `${cfg.kind}:${cfg.provider_id}`);

  const reasons: string[] = [];
  if (!indiaAiConfigured) {
    reasons.push('Configure an India-only AI provider (vertex or azure_bedrock)');
  } else if (!indiaAiTested) {
    reasons.push('Run and pass Test Connection on the active India-only AI provider');
  }
  if (!passingEval) {
    reasons.push(
      'Record a passing scribe eval on owner_clips (0% hallucinated doses, F1 >= 92%, vertex_mumbai)',
    );
  }
  if (syntheticEnabled.length > 0) {
    reasons.push(`Disable synthetic-only providers first: ${syntheticEnabled.join(', ')}`);
  }

  return {
    ok: reasons.length === 0,
    checks: {
      india_ai_configured: indiaAiConfigured,
      india_ai_tested: indiaAiTested,
      scribe_eval_passed: passingEval,
      no_synthetic_providers: syntheticEnabled.length === 0,
    },
    reasons,
  };
}
