import { DockManifestSchema } from '@clinic-os/schemas';
import { describe, expect, it } from 'vitest';
import { manifest, settings } from '../manifest';

describe('followup-reminders manifest', () => {
  it('passes the manifest schema', () => {
    expect(DockManifestSchema.safeParse(manifest).success).toBe(true);
  });

  it('keeps manifest.name free of HTML-sensitive characters (L-053)', () => {
    expect(manifest.name).not.toMatch(/[&<>]/);
  });

  it('namespaces routes and tables under the dock id', () => {
    for (const r of manifest.routes) expect(r.path.startsWith('/followup-reminders')).toBe(true);
    for (const t of manifest.tables) expect(t.startsWith('dk_followup_reminders_')).toBe(true);
  });

  it('has defaults for every setting', () => {
    expect(() => settings.parse({})).not.toThrow();
  });
});
