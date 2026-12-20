import { DurableObject } from 'cloudflare:workers';
import { ClinicRealtimeHubCore } from '@clinic-os/station/realtime';
import type { Env } from './env';

/**
 * SQLite-backed Durable Object hub (Workers Free Tier compatible via `new_sqlite_classes`)
 * holding live SSE connections and a bounded replay buffer for one clinic (`idFromName(clinicId)`).
 */
export class ClinicRealtimeHub extends DurableObject<Env> {
  private readonly core: ClinicRealtimeHubCore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.core = new ClinicRealtimeHubCore({ sql: ctx.storage.sql });
  }

  override fetch(request: Request): Promise<Response> {
    return this.core.fetch(request);
  }
}
