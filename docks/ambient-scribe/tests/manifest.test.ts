import { DockManifestSchema } from '@clinic-os/schemas';
import { describe, expect, it } from 'vitest';
import { manifest, settings } from '../manifest';

describe('ambient-scribe manifest', () => {
  it('passes the manifest schema', () => {
    expect(DockManifestSchema.safeParse(manifest).success).toBe(true);
  });

  it('namespaces routes and tables under the dock id', () => {
    for (const r of manifest.routes) expect(r.path.startsWith('/ambient-scribe')).toBe(true);
    for (const t of manifest.tables) expect(t.startsWith('dk_ambient_scribe_')).toBe(true);
  });

  it('has defaults for every setting', () => {
    expect(() => settings.parse({})).not.toThrow();
  });

  it('declares the consult.capture slot for the consultation workspace', () => {
    expect(manifest.slots).toEqual(['consult.capture']);
  });
});
