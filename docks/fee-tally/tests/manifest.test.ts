import { DockManifestSchema } from '@clinic-os/schemas';
import { describe, expect, it } from 'vitest';
import { manifest, settings } from '../manifest';

describe('fee-tally manifest', () => {
  it('passes the manifest schema', () => {
    expect(DockManifestSchema.safeParse(manifest).success).toBe(true);
  });

  it('namespaces routes and tables under the dock id', () => {
    for (const r of manifest.routes) expect(r.path.startsWith('/fee-tally')).toBe(true);
    for (const t of manifest.tables) expect(t.startsWith('dk_fee_tally_')).toBe(true);
  });

  it('declares mvp tier, payments.record capability, and outbox events', () => {
    expect(manifest.tier).toBe('mvp');
    expect(manifest.capabilities.provides).toContain('payments.record');
    expect(manifest.events.emits).toContain('invoice.paid');
    expect(manifest.events.consumes).toContain('encounter.created');
  });

  it('has defaults for every setting', () => {
    expect(() => settings.parse({})).not.toThrow();
  });
});
