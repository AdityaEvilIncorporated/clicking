import { DockManifestSchema } from '@clinic-os/schemas';
import { describe, expect, it } from 'vitest';
import { manifest, settings } from '../manifest';

describe('quick-dictate manifest', () => {
  it('passes the manifest schema', () => {
    expect(DockManifestSchema.safeParse(manifest).success).toBe(true);
  });

  it('uses mvp tier, HTML-safe name, and namespaces routes and tables under quick-dictate', () => {
    expect(manifest.tier).toBe('mvp');
    expect(manifest.name).not.toMatch(/[&<>]/);
    expect(manifest.slots).toContain('consult.dictate');
    for (const r of manifest.routes) expect(r.path.startsWith('/quick-dictate')).toBe(true);
    for (const t of manifest.tables) expect(t.startsWith('dk_quick_dictate_')).toBe(true);
  });

  it('has defaults for every setting', () => {
    expect(settings.parse({})).toEqual({
      max_clip_seconds: 60,
      auto_merge_into_draft: true,
    });
  });
});
